import { activeAt } from "./input.js";
import type { DeskState } from "./model.js";
import { closedAt } from "./space.js";
import { currentLeg, find, openCases } from "./state.js";

interface Assignment {
  kind: "late_transfer" | "closed_installation" | "return_due" | "count_due" | "case";
  id: string;
  desk: string;
  at: number;
  loan?: string;
}

const rank: Record<Assignment["kind"], number> = {
  case: 0,
  late_transfer: 1,
  closed_installation: 2,
  return_due: 3,
  count_due: 4,
};

export function worklist(state: DeskState, at: number, horizon: number, location?: string) {
  const result: Assignment[] = [];
  for (const loan of Object.values(state.loans)) {
    if (loan.status !== "accepted") continue;
    const custody = find(state.custody, loan.id);
    if (!custody) continue;
    const transfer = currentLeg(state, loan.id);
    for (const hold of openCases(state, loan.id)) {
      result.push({
        kind: "case",
        id: hold.id,
        desk: custody.location,
        at: hold.openedAt,
        loan: loan.id,
      });
    }
    if (transfer && transfer.due <= horizon && transfer.status !== "open") {
      result.push({
        kind: "late_transfer",
        id: transfer.id,
        desk: transfer.status === "returning" ? transfer.from : transfer.to,
        at: transfer.due,
        loan: loan.id,
      });
    }
    if (loan.due <= horizon) {
      result.push({
        kind: "return_due",
        id: loan.id,
        desk: custody.location,
        at: loan.due,
        loan: loan.id,
      });
    }
  }
  for (const booking of Object.values(state.bookings)) {
    if (booking.status !== "installed") continue;
    const room = find(state.rooms, booking.room);
    const isClosed = room && closedAt(state, room, at);
    if (isClosed || !activeAt(booking.interval, at)) {
      result.push({
        kind: "closed_installation",
        id: booking.id,
        desk: booking.room,
        at: Math.min(at, booking.interval.end),
        loan: booking.loan,
      });
    }
  }
  for (const round of Object.values(state.rounds)) {
    if (round.status === "open" && round.due <= horizon && round.items.some((entry) => !entry.result)) {
      result.push({
        kind: "count_due",
        id: round.id,
        desk: round.location,
        at: round.due,
      });
    }
  }
  const visible = result.filter((entry) => !location || location === entry.desk);
  visible.sort((a, b) => rank[a.kind] - rank[b.kind] || a.at - b.at || a.id.localeCompare(b.id));
  return {
    asOf: at,
    through: horizon,
    assignments: visible.map((entry) => ({ ...entry, overdue: entry.at < at })),
  };
}

