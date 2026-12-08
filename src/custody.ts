import { bad, conflict, forbidden, requireVersion } from "./errors.js";
import { fields, id, instant, select, text, version } from "./input.js";
import { activeLoan } from "./loan.js";
import { reportSealMismatch } from "./hold.js";
import type { Actor, Booking, DeskState, Leg, LoanRecord } from "./model.js";
import { checkInstall, endInstallation, markInstalled } from "./space.js";
import { currentLeg, get, insert, installedBooking, openCases, requireClear } from "./state.js";

const staging = "staging";
const purposes = ["arrival", "installation", "removal", "return"] as const;

function requireDesk(actor: Actor, location: string): void {
  if (actor.location !== location) {
    forbidden(`Only the desk at ${location} can sign this operation`);
  }
}

function bookingFor(state: DeskState, bookingId: unknown, loan: LoanRecord): Booking {
  const booking = get(state.bookings, id(bookingId, "booking"), "booking");
  if (booking.loan !== loan.id) {
    conflict("wrong_reservation", "The reservation belongs to another loan");
  }
  return booking;
}

function planRoute(state: DeskState, loan: LoanRecord, purpose: Leg["purpose"], link: unknown) {
  const holder = get(state.custody, loan.id, "custody").location;
  const branch = installedBooking(state, loan.id);
  if (purpose === "arrival") {
    if (holder !== loan.lender || link !== undefined) {
      conflict("wrong_custody", "Arrival is only from the lender before receipt");
    }
    return { from: holder, to: staging };
  }
  if (purpose === "installation") {
    const booking = bookingFor(state, link, loan);
    if (holder !== staging || branch || booking.status !== "reserved") {
      conflict("wrong_custody", "An installation starts from staging with a reserved slot");
    }
    return { from: staging, to: booking.room, booking: booking.id };
  }
  if (purpose === "removal") {
    const booking = bookingFor(state, link, loan);
    if (holder !== booking.room || branch?.id !== booking.id) {
      conflict("wrong_custody", "Removal must start at the installed exhibit");
    }
    return { from: holder, to: staging, booking: booking.id };
  }
  if (holder !== staging || branch || link !== undefined) {
    conflict("wrong_custody", "Returns leave staging after removal from display");
  }
  return { from: staging, to: loan.lender };
}

export function issueLeg(state: DeskState, input: unknown, at: number): Leg {
  const body = fields(input, ["id", "loan", "purpose", "booking", "carrier", "seal", "receiveBy"]);
  const loan = activeLoan(state, id(body.loan, "loan"));
  requireClear(state, loan.id);
  const existingLeg = currentLeg(state, loan.id);
  if (existingLeg) {
    conflict("transfer_pending", "Earlier transfer has not been resolved", { transfer: existingLeg.id });
  }
  const purpose = select(body.purpose, "purpose", purposes);
  const route = planRoute(state, loan, purpose, body.booking);
  const due = instant(body.receiveBy, "receiveBy");
  if (due <= at || (purpose !== "return" && due > loan.due)) {
    bad("Receipt deadline must be in the future and respect the loan window");
  }
  if (purpose === "installation" && route.booking) {
    const booking = get(state.bookings, route.booking, "booking");
    if (due < booking.interval.start || due >= booking.interval.end) {
      bad("Installation deadline must fall inside the reservation");
    }
  }
  return insert(state.legs, id(body.id, "id"), {
    id: id(body.id, "id"),
    loan: loan.id,
    purpose,
    ...route,
    carrier: id(body.carrier, "carrier"),
    expectedSeal: text(body.seal, "seal", 48),
    status: "open",
    openedAt: at,
    due,
    version: 1,
  }, "transfer");
}

export function dispatchLeg(state: DeskState, input: unknown, actor: Actor, at: number): Leg {
  const body = fields(input, ["id", "version"]);
  const leg = get(state.legs, id(body.id, "id"), "transfer");
  requireVersion(leg.version, version(body.version), "transfer");
  requireDesk(actor, leg.from);
  requireClear(state, leg.loan);
  const custody = get(state.custody, leg.loan, "custody");
  if (leg.status !== "open" || custody.location !== leg.from || at >= leg.due) {
    conflict("cannot_dispatch", "Only an open, current transfer before its deadline can leave");
  }
  if (leg.purpose === "installation") {
    const booking = get(state.bookings, leg.booking!, "booking");
    checkInstall(state, booking, at);
  }
  if (leg.purpose === "removal") {
    endInstallation(get(state.bookings, leg.booking!, "booking"), at);
  }
  leg.status = "departed";
  leg.departedAt = at;
  leg.version += 1;
  return leg;
}

export function receiveLeg(
  state: DeskState, input: unknown, actor: Actor, at: number,
): { disposition: "received"; leg: Leg } | { disposition: "held"; caseId: string } {
  const body = fields(input, ["id", "version", "seal"]);
  const leg = get(state.legs, id(body.id, "id"), "transfer");
  requireVersion(leg.version, version(body.version), "transfer");
  requireDesk(actor, leg.to);
  if (leg.status !== "departed") {
    conflict("transfer_not_in_transit", "The departure must be accepted before receipt");
  }
  const observed = text(body.seal, "seal", 48);
  if (observed !== leg.expectedSeal) {
    const hold = reportSealMismatch(state, leg, observed, actor, at);
    return { disposition: "held", caseId: hold.id };
  }
  if (openCases(state, leg.loan).length > 0) {
    conflict("loan_on_hold", "Resolve the open case before signing for the exhibit");
  }
  const custody = get(state.custody, leg.loan, "custody");
  if (custody.location !== leg.from || at < (leg.departedAt ?? Infinity)) {
    conflict("wrong_custody", "Transfer has no matching sender custody and departure time");
  }
  if (leg.purpose === "installation") {
    markInstalled(state, get(state.bookings, leg.booking!, "booking"), at);
  }
  const loan = activeLoan(state, leg.loan);
  if (leg.purpose === "return") {
    loan.status = "returned";
    loan.version += 1;
    for (const booking of Object.values(state.bookings)) {
      if (booking.loan === loan.id && booking.status === "reserved") {
        booking.status = "cancelled";
        booking.version += 1;
      }
    }
  }
  custody.location = leg.to;
  custody.desk = actor.id;
  custody.since = at;
  custody.receipt = leg.id;
  leg.status = "received";
  leg.receivedAt = at;
  leg.receivedSeal = observed;
  leg.version += 1;
  return { disposition: "received", leg };
}

export function cancelLeg(state: DeskState, input: unknown): Leg {
  const body = fields(input, ["id", "version", "reason"]);
  const leg = get(state.legs, id(body.id, "id"), "transfer");
  requireVersion(leg.version, version(body.version), "transfer");
  if (leg.status !== "open") {
    conflict("departure_already_signed", "A signed departure must be resolved by receipt, not cancelled");
  }
  leg.status = "cancelled";
  leg.cancellationReason = text(body.reason, "reason");
  leg.version += 1;
  return leg;
}

