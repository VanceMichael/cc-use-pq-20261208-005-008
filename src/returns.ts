import { conflict, forbidden, requireVersion } from "./errors.js";
import { fields, id, text, version } from "./input.js";
import { reportSealMismatch } from "./hold.js";
import type { Actor, DeskState, Leg } from "./model.js";
import { get, requireClear } from "./state.js";

export function sendBackToOrigin(state: DeskState, input: unknown, actor: Actor, at: number) {
  const body = fields(input, ["id", "version", "reason"]);
  const leg = get(state.legs, id(body.id, "id"), "transfer");
  requireVersion(leg.version, version(body.version), "transfer");
  if (actor.location !== leg.to) {
    forbidden("Only the destination desk can decline a delivery it was due to receive");
  }
  if (leg.status !== "departed") {
    conflict("not_departed", "A return to the sender requires a signed departure");
  }
  if (leg.purpose === "removal") {
    conflict("cannot_restore_installation", "A removal must be received at staging once the room has been cleared");
  }
  requireClear(state, leg.loan);
  leg.status = "returning";
  leg.refusedAt = at;
  leg.refusedBy = actor.id;
  leg.cancellationReason = text(body.reason, "reason", 400);
  leg.version += 1;
  return leg;
}

export function confirmBackAtOrigin(
  state: DeskState, input: unknown, actor: Actor, at: number,
): { disposition: "returned_to_origin"; leg: Leg } | { disposition: "held"; caseId: string } {
  const body = fields(input, ["id", "version", "seal"]);
  const leg = get(state.legs, id(body.id, "id"), "transfer");
  requireVersion(leg.version, version(body.version), "transfer");
  if (actor.location !== leg.from) {
    forbidden("Only the original desk can acknowledge the return to sender");
  }
  if (leg.status !== "returning" || leg.refusedAt === undefined || at < leg.refusedAt) {
    conflict("no_return_pending", "A destination desk must first mark the leg for return");
  }
  const observed = text(body.seal, "seal", 48);
  if (observed !== leg.expectedSeal) {
    const incident = reportSealMismatch(state, leg, observed, actor, at, leg.from);
    return { disposition: "held", caseId: incident.id };
  }
  requireClear(state, leg.loan);
  const custody = get(state.custody, leg.loan, "custody");
  if (custody.location !== leg.from) {
    conflict("wrong_custody", "The original desk no longer matches this transfer");
  }
  leg.status = "returned_to_origin";
  leg.returnedAt = at;
  leg.version += 1;
  custody.receipt = leg.id;
  custody.since = at;
  custody.desk = actor.id;
  return { disposition: "returned_to_origin", leg };
}

