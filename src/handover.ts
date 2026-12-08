import { conflict, forbidden, requireVersion } from "./errors.js";
import { fields, id, instant, text, version } from "./input.js";
import type { Actor, DeskState } from "./model.js";
import { find, get, insert } from "./state.js";
import { deskQueue } from "./tally.js";

export interface DeskHandover {
  id: string;
  location: string;
  from: string;
  incoming: string;
  openedAt: number;
  respondBy: number;
  scope: DutyOutline;
  memo: string;
  status: "offered" | "accepted" | "declined" | "cancelled";
  version: number;
  response?: string;
  signedAt?: number;
}

interface DutyOutline {
  retaining: RetainedDuty[];
  expecting: RouteDuty[];
  releasing: RouteDuty[];
  countSheets: string[];
}

interface RetainedDuty {
  loan: string;
  receipt: string;
  awaitingReceipt: boolean;
  holds: string[];
}

interface RouteDuty {
  transfer: string;
  loan: string;
  deadline: number;
  holds: string[];
}

function outline(state: DeskState, location: string, at: number): DutyOutline {
  const queue = deskQueue(state, location, at);
  const route = (entry: (typeof queue)["incoming"][number]) => ({
    transfer: entry.transfer,
    loan: entry.loan,
    deadline: entry.due,
    holds: entry.holds,
  });
  const byTransfer = (a: RouteDuty, b: RouteDuty) => a.transfer.localeCompare(b.transfer);
  return {
    retaining: queue.retained.map((entry) => ({
      loan: entry.loan,
      receipt: entry.receipt,
      awaitingReceipt: entry.awaitingReceipt,
      holds: entry.holds,
    })).sort((a, b) => a.loan.localeCompare(b.loan)),
    expecting: queue.incoming.map(route).sort(byTransfer),
    releasing: queue.outgoing.map(route).sort(byTransfer),
    countSheets: Object.values(state.rounds)
      .filter((round) => round.location === location && round.status === "open")
      .map((round) => round.id).sort(),
  };
}

function dutyDelta<T>(old: T[], current: T[], key: (item: T) => string) {
  const was = new Map(old.map((entry) => [key(entry), entry]));
  const now = new Map(current.map((entry) => [key(entry), entry]));
  return {
    added: current.filter((entry) => !was.has(key(entry))).map(key),
    removed: old.filter((entry) => !now.has(key(entry))).map(key),
    changed: current.filter((entry) => {
      const original = was.get(key(entry));
      return original && JSON.stringify(original) !== JSON.stringify(entry);
    }).map(key),
  };
}

function difference(previous: DutyOutline, next: DutyOutline) {
  const result = {
    retaining: dutyDelta(previous.retaining.map(sortRetained), next.retaining.map(sortRetained), (duty) => duty.loan),
    expecting: dutyDelta(previous.expecting.map(sortRoute), next.expecting.map(sortRoute), (duty) => duty.transfer),
    releasing: dutyDelta(previous.releasing.map(sortRoute), next.releasing.map(sortRoute), (duty) => duty.transfer),
    countSheets: dutyDelta(previous.countSheets, next.countSheets, (sheet) => sheet),
  };
  return {
    ...result,
    changed: Object.values(result).some((section) =>
      section.added.length > 0 || section.removed.length > 0 || section.changed.length > 0),
  };
}

// Persistence canonicalizes object keys. Compare business fields in the same
// order after reloading the offered snapshot.
function sortRetained(record: RetainedDuty): RetainedDuty {
  return {
    awaitingReceipt: record.awaitingReceipt,
    holds: record.holds,
    loan: record.loan,
    receipt: record.receipt,
  };
}

function sortRoute(record: RouteDuty): RouteDuty {
  return {
    deadline: record.deadline,
    holds: record.holds,
    loan: record.loan,
    transfer: record.transfer,
  };
}

function activeOffer(state: DeskState, handoverId: string, expected: number): DeskHandover {
  const handover = get(state.handovers, handoverId, "handover");
  requireVersion(handover.version, expected, "handover");
  if (handover.status !== "offered") conflict("handover_closed", "This offer already has a final decision");
  return handover;
}

export function offerHandover(state: DeskState, input: unknown, actor: Actor, at: number): DeskHandover {
  const body = fields(input, ["id", "incoming", "respondBy", "memo"]);
  const location = actor.location;
  if (!location) forbidden("Only a desk operator may offer a handover");
  const incoming = id(body.incoming, "incoming");
  if (incoming === actor.id) conflict("same_operator", "Handover must be signed by two different operators");
  const respondBy = instant(body.respondBy, "respondBy");
  if (respondBy <= at || respondBy > at + 4 * 3_600_000) {
    conflict("handover_timing", "A handover must be acknowledged within four hours");
  }
  if (Object.values(state.handovers).some((hand) => hand.location === location
    && hand.status === "offered" && hand.respondBy > at)) {
    conflict("offer_in_progress", "A live offer already exists at this desk");
  }
  return insert(state.handovers, id(body.id, "id"), {
    id: id(body.id, "id"),
    location,
    from: actor.id,
    incoming,
    openedAt: at,
    respondBy,
    scope: outline(state, location, at),
    memo: text(body.memo, "memo", 400),
    status: "offered",
    version: 1,
  }, "handover");
}

export function refreshHandover(state: DeskState, input: unknown, actor: Actor, at: number): DeskHandover {
  const body = fields(input, ["id", "version", "memo"]);
  const handover = activeOffer(state, id(body.id, "id"), version(body.version));
  if (actor.id !== handover.from || actor.location !== handover.location) {
    forbidden("Only the offering operator may refresh a handover");
  }
  if (at >= handover.respondBy) conflict("offer_expired", "This handover expired; make a new offer");
  handover.scope = outline(state, handover.location, at);
  handover.memo = text(body.memo, "memo", 400);
  handover.version += 1;
  return handover;
}

export function answerHandover(state: DeskState, input: unknown, actor: Actor, at: number): DeskHandover {
  const body = fields(input, ["id", "version", "accept", "response"]);
  const handover = activeOffer(state, id(body.id, "id"), version(body.version));
  if (actor.id !== handover.incoming || actor.location !== handover.location) {
    forbidden("Only the nominated operator at the same desk can answer");
  }
  if (at >= handover.respondBy) conflict("offer_expired", "The offer must be refreshed under a new identifier");
  if (typeof body.accept !== "boolean") conflict("answer_required", "Accept or decline is required");
  if (body.accept) {
    const delta = difference(handover.scope, outline(state, handover.location, at));
    if (delta.changed) {
      conflict("duties_changed", "Transfer commitments changed after the offer was written", delta);
    }
  }
  handover.status = body.accept ? "accepted" : "declined";
  handover.response = text(body.response, "response", 300);
  handover.signedAt = at;
  handover.version += 1;
  return handover;
}

export function cancelHandover(state: DeskState, input: unknown, actor: Actor, at: number): DeskHandover {
  const body = fields(input, ["id", "version", "reason"]);
  const handover = activeOffer(state, id(body.id, "id"), version(body.version));
  if (actor.id !== handover.from && actor.role !== "lead") {
    forbidden("Only the offering operator or lead can cancel this handover");
  }
  handover.status = "cancelled";
  handover.response = text(body.reason, "reason", 300);
  handover.signedAt = at;
  handover.version += 1;
  return handover;
}

export function handoverView(state: DeskState, handoverId: string, actor: Actor, at: number) {
  const handover = get(state.handovers, handoverId, "handover");
  if (actor.role !== "lead" && actor.location !== handover.location) {
    forbidden("Only that desk or a lead may inspect the handover");
  }
  return {
    handover,
    expired: handover.status === "offered" && at >= handover.respondBy,
    differences: handover.status === "offered"
      ? difference(handover.scope, outline(state, handover.location, at))
      : null,
  };
}

export function pendingHandover(state: DeskState, location: string, at: number) {
  const offer = Object.values(state.handovers).find((item) =>
    item.location === location && item.status === "offered" && item.respondBy > at);
  return offer ? find(state.handovers, offer.id)?.id : undefined;
}

