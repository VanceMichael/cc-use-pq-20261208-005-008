import { bad, conflict, requireVersion } from "./errors.js";
import { activeAt, contains, fields, id, integer, overlaps, select, text, version, window, type Window } from "./input.js";
import { activeLoan } from "./loan.js";
import { conditionBands, type Booking, type Closure, type DeskState, type ExhibitRoom, type LoanRecord } from "./model.js";
import { currentLeg, get, insert, requireClear } from "./state.js";

function bands(value: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.length > conditionBands.length) {
    bad("A room must support at least one defined condition band");
  }
  const result = value.map((band) => select(band, "conditionBand", conditionBands));
  if (new Set(result).size !== result.length) bad("Repeated condition band");
  return result;
}

export function registerRoom(state: DeskState, input: unknown): ExhibitRoom {
  const body = fields(input, ["id", "name", "publicName", "opensAt", "closesAt", "bands", "capacity"]);
  const room = id(body.id, "id");
  if (!room.startsWith("room-")) bad("Room identifiers must start with room-");
  return insert(state.rooms, room, {
    id: room,
    name: text(body.name, "name", 100),
    publicName: text(body.publicName, "publicName", 100),
    open: window(body.opensAt, body.closesAt),
    bands: bands(body.bands),
    capacity: integer(body.capacity, "capacity", 1, 1_000),
    version: 1,
  }, "room");
}

export function closeRoom(state: DeskState, input: unknown, at: number): Closure {
  const body = fields(input, ["id", "room", "roomVersion", "startsAt", "endsAt", "reason"]);
  const room = get(state.rooms, id(body.room, "room"), "room");
  requireVersion(room.version, version(body.roomVersion), "room");
  const interval = window(body.startsAt, body.endsAt);
  if (!contains(room.open, interval) || interval.end <= at) {
    bad("Closure must overlap future hours within the room's advertised span");
  }
  const closureId = id(body.id, "id");
  const result = insert(state.closures, closureId, {
    id: closureId,
    room: room.id,
    interval,
    reason: text(body.reason, "reason"),
  }, "closure");
  room.version += 1;
  return result;
}

export function releaseClosure(state: DeskState, input: unknown, at: number): Closure {
  const body = fields(input, ["id", "roomVersion"]);
  const closure = get(state.closures, id(body.id, "id"), "closure");
  const room = get(state.rooms, closure.room, "room");
  requireVersion(room.version, version(body.roomVersion), "room");
  if (closure.releasedAt !== undefined || at >= closure.interval.end) {
    conflict("closure_inactive", "That closure no longer prevents new bookings");
  }
  closure.releasedAt = at;
  room.version += 1;
  return closure;
}

function occupiedInterval(booking: Booking, candidate: Window): Window | undefined {
  if (booking.status === "cancelled" || booking.status === "ended") return;
  if (booking.status === "installed") {
    // A late removal still occupies physical space after the booked end.
    return { start: booking.interval.start, end: Math.max(booking.interval.end, candidate.end) };
  }
  return booking.interval;
}

export function peakOccupancy(
  bookings: Booking[],
  interval: Window,
): { peak: number; at: number } {
  const events: Array<{ at: number; units: number }> = [];
  for (const booking of bookings) {
    const occupied = occupiedInterval(booking, interval);
    if (!occupied || !overlaps(occupied, interval)) continue;
    events.push({
      at: Math.max(occupied.start, interval.start),
      units: booking.units,
    });
    events.push({
      at: Math.min(occupied.end, interval.end),
      units: -booking.units,
    });
  }
  events.sort((a, b) => (a.at - b.at) || (a.units - b.units));
  let current = 0;
  let peak = 0;
  let at = interval.start;
  for (const event of events) {
    current += event.units;
    if (current > peak) {
      peak = current;
      at = event.at;
    }
  }
  return { peak, at };
}

function roomBookings(state: DeskState, room: string): Booking[] {
  return Object.values(state.bookings).filter((booking) => booking.room === room);
}

export function closedAt(state: DeskState, room: ExhibitRoom, at: number): boolean {
  return !activeAt(room.open, at) || Object.values(state.closures).some(
    (closure) => closure.room === room.id && activeAt(closure.interval, at)
      && (closure.releasedAt === undefined || closure.releasedAt > at),
  );
}

function checkPlacement(state: DeskState, room: ExhibitRoom, loan: LoanRecord, interval: Window) {
  if (!room.bands.includes(loan.band)) {
    conflict("condition_band", "Room cannot be assigned this loan's handling band");
  }
  if (!contains(loan.displayWindow, interval) || !contains(room.open, interval)) {
    conflict("window_bounds", "Reservation lies outside the loan or room window");
  }
  const closures = Object.values(state.closures).filter(
    (closure) => closure.room === room.id && closure.releasedAt === undefined && overlaps(closure.interval, interval),
  );
  if (closures.length > 0) {
    conflict("room_closed", "Reservation would cross a room closure", closures.map((closure) => closure.id));
  }
  const collisions = Object.values(state.bookings).filter(
    (booking) => booking.loan === loan.id && overlaps(booking.interval, interval)
      && (booking.status === "reserved" || booking.status === "installed"),
  );
  if (collisions.length > 0) {
    conflict("loan_already_booked", "One exhibit cannot occupy two rooms at once", collisions.map((b) => b.id));
  }
  const { peak, at } = peakOccupancy(roomBookings(state, room.id), interval);
  if (peak + loan.footprint > room.capacity) {
    conflict("room_capacity", "Room capacity would be exceeded", { at, used: peak, requested: loan.footprint });
  }
}

export function reserveSpace(state: DeskState, input: unknown, at: number): Booking {
  const body = fields(input, ["id", "loan", "room", "roomVersion", "startsAt", "endsAt"]);
  const loan = activeLoan(state, id(body.loan, "loan"));
  const room = get(state.rooms, id(body.room, "room"), "room");
  requireVersion(room.version, version(body.roomVersion), "room");
  requireClear(state, loan.id);
  const interval = window(body.startsAt, body.endsAt);
  if (interval.start < at) bad("A new reservation cannot start in the past");
  checkPlacement(state, room, loan, interval);
  return insert(state.bookings, id(body.id, "id"), {
    id: id(body.id, "id"),
    loan: loan.id,
    room: room.id,
    interval,
    units: loan.footprint,
    status: "reserved",
    version: 1,
  }, "booking");
}

export function cancelBooking(state: DeskState, input: unknown): Booking {
  const body = fields(input, ["id", "version"]);
  const booking = get(state.bookings, id(body.id, "id"), "booking");
  requireVersion(booking.version, version(body.version), "booking");
  if (booking.status !== "reserved" || currentLeg(state, booking.loan)?.booking === booking.id) {
    conflict("booking_bound", "Only unused reservations without a pending transfer can be cancelled");
  }
  booking.status = "cancelled";
  booking.version += 1;
  return booking;
}

export function checkInstall(state: DeskState, booking: Booking, at: number): void {
  const room = get(state.rooms, booking.room, "room");
  if (booking.status !== "reserved" || !activeAt(booking.interval, at)) {
    conflict("reservation_inactive", "Installation needs an active unfilled reservation");
  }
  if (closedAt(state, room, at)) {
    conflict("room_closed", "The room cannot receive installations during a closure");
  }
  const occupied = roomBookings(state, room.id).filter((b) => b.status === "installed");
  const used = occupied.reduce((sum, b) => sum + b.units, 0);
  if (used + booking.units > room.capacity) {
    conflict("room_physically_full", "Existing exhibits must be removed before this loan can be installed");
  }
}

export function markInstalled(state: DeskState, booking: Booking, at: number): void {
  checkInstall(state, booking, at);
  booking.status = "installed";
  booking.version += 1;
}

export function endInstallation(booking: Booking, at: number): void {
  if (booking.status !== "installed") {
    conflict("not_installed", "Only an installed booking can record a removal");
  }
  booking.status = "ended";
  booking.endedAt = at;
  booking.version += 1;
}

export function availability(state: DeskState, roomId: string, interval: Window) {
  const room = get(state.rooms, roomId, "room");
  if (!contains(room.open, interval)) {
    bad("Availability can only be checked inside the room opening window");
  }
  const reservations = roomBookings(state, room.id);
  return {
    room,
    occupied: peakOccupancy(reservations, interval),
    closures: Object.values(state.closures)
      .filter((c) => c.room === roomId && c.releasedAt === undefined && overlaps(c.interval, interval))
      .map((c) => c.id).sort(),
    activeBookings: reservations.filter((b) => {
      const occupied = occupiedInterval(b, interval);
      return occupied && overlaps(occupied, interval);
    }).map((b) => b.id).sort(),
  };
}

