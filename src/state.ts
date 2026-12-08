import { conflict, missing } from "./errors.js";
import type { Booking, DeskState, HoldCase, Leg } from "./model.js";

export function find<T>(items: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(items, key) ? items[key] : undefined;
}

export function get<T>(items: Record<string, T>, key: string, kind: string): T {
  const result = find(items, key);
  if (!result) missing(kind, key);
  return result;
}

export function insert<T>(items: Record<string, T>, key: string, entry: T, kind: string): T {
  if (Object.hasOwn(items, key)) {
    conflict("duplicate_id", `${kind} ${key} already exists`);
  }
  Object.defineProperty(items, key, {
    value: entry,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return entry;
}

export function currentLeg(state: DeskState, loan: string): Leg | undefined {
  return Object.values(state.legs).find(
    (leg) => leg.loan === loan && (leg.status === "open" || leg.status === "departed" || leg.status === "returning"),
  );
}

export function installedBooking(state: DeskState, loan: string): Booking | undefined {
  return Object.values(state.bookings).find(
    (booking) => booking.loan === loan && booking.status === "installed",
  );
}

export function openCases(state: DeskState, loan: string): HoldCase[] {
  return Object.values(state.cases).filter(
    (entry) => entry.loan === loan && entry.status !== "cleared",
  );
}

export function requireClear(state: DeskState, loan: string): void {
  const holds = openCases(state, loan);
  if (holds.length > 0) {
    conflict("loan_on_hold", "This loan must remain with its current custodian", holds.map((entry) => entry.id));
  }
}

