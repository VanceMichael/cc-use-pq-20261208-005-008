import { bad, conflict } from "./errors.js";
import { fields, id, iso } from "./input.js";
import type { Actor, DeskState, ShiftTally } from "./model.js";
import { currentLeg, get, insert, openCases } from "./state.js";

export function operatingDay(at: number): string {
  // The desk closes its books on the exhibition's UTC+08 business day.
  return iso(at + 8 * 3_600_000).slice(0, 10);
}

function order(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

export function liveTally(state: DeskState, at: number) {
  const today = operatingDay(at);
  const loans = Object.values(state.loans);
  const legs = Object.values(state.legs);
  const active = loans.filter((loan) => loan.status === "accepted");
  const casesAwaitingAction = order(active.flatMap((loan) => openCases(state, loan.id).map((entry) => entry.id)));
  const returned = order(legs.filter(
    (leg) => leg.purpose === "return" && leg.status === "received"
      && leg.receivedAt !== undefined && operatingDay(leg.receivedAt) === today,
  ).map((leg) => leg.loan));
  const circulating = active.flatMap((loan) => {
    const custody = get(state.custody, loan.id, "custody");
    const leg = currentLeg(state, loan.id);
    if (leg?.status === "departed" || leg?.status === "returning") {
      return [{ loan: loan.id, at: custody.location, transfer: leg.id }];
    }
    if (custody.location === loan.lender) return [];
    return [{ loan: loan.id, at: custody.location }];
  }).sort((a, b) => a.loan.localeCompare(b.loan));
  return {
    day: today,
    loans: active.length,
    returned,
    casesAwaitingAction,
    installed: order(Object.values(state.bookings).filter((booking) => booking.status === "installed")
      .map((booking) => booking.loan)),
    transfersAwaitingReceipt: order(legs.filter((leg) => leg.status === "departed" || leg.status === "returning").map((leg) => leg.id)),
    circulating,
  };
}

export function fileTally(state: DeskState, input: unknown, actor: Actor, at: number): ShiftTally {
  const body = fields(input, ["id", "day"]);
  const day = operatingDay(at);
  if (body.day !== day) bad("Only the current exhibition day can be filed");
  if (Object.values(state.tallies).some((tally) => tally.day === day)) {
    conflict("day_already_filed", "The original signed tally for this day is retained");
  }
  const tallyId = id(body.id, "id");
  return insert(state.tallies, tallyId, {
    id: tallyId,
    filedAt: at,
    filedBy: actor.id,
    ...liveTally(state, at),
  }, "tally");
}

export function deskQueue(state: DeskState, location: string, at: number) {
  const outgoing = Object.values(state.legs).filter((leg) => leg.from === location && leg.status === "open");
  const incoming = Object.values(state.legs).filter((leg) =>
    (leg.to === location && leg.status === "departed") ||
      (leg.from === location && leg.status === "returning"));
  const returnedToSender = incoming.filter((leg) => leg.status === "returning").map((leg) => leg.id);
  const retained = Object.values(state.loans)
    .filter((loan) => loan.status === "accepted" && get(state.custody, loan.id, "custody").location === location)
    .map((loan) => {
      const custody = get(state.custody, loan.id, "custody");
      const leg = currentLeg(state, loan.id);
      return {
        loan: loan.id,
        label: loan.inventoryLabel,
        since: custody.since,
        due: loan.due,
        receipt: custody.receipt,
        awaitingReceipt: leg?.status === "departed",
        holds: openCases(state, loan.id).map((entry) => entry.id).sort(),
      };
    });
  const summarize = (list: typeof outgoing) => list.map((leg) => ({
    transfer: leg.id,
    loan: leg.loan,
    from: leg.from,
    to: leg.to,
    purpose: leg.purpose,
    due: leg.due,
    overdue: leg.due < at,
    holds: openCases(state, leg.loan).map((entry) => entry.id).sort(),
  })).sort((a, b) => a.due - b.due || a.transfer.localeCompare(b.transfer));
  return {
    location,
    outgoing: summarize(outgoing),
    incoming: summarize(incoming),
    returnedToSender: returnedToSender.sort(),
    retained: retained.sort((a, b) => a.due - b.due || a.loan.localeCompare(b.loan)),
  };
}

