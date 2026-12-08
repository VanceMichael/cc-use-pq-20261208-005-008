import { conflict, forbidden, requireVersion } from "./errors.js";
import { activeAt, fields, id, text, version } from "./input.js";
import { activeLoan } from "./loan.js";
import type { Actor, DeskState, Notice } from "./model.js";
import { closedAt } from "./space.js";
import { find, get, insert, openCases } from "./state.js";

export function draftNotice(state: DeskState, input: unknown, actor: Actor): Notice {
  const body = fields(input, ["id", "booking", "label", "accessNote"]);
  const booking = get(state.bookings, id(body.booking, "booking"), "booking");
  activeLoan(state, booking.loan);
  if (booking.status !== "reserved" && booking.status !== "installed") {
    conflict("booking_inactive", "Notices need an active reservation or installation");
  }
  const drafts = Object.values(state.notices).filter(
    (notice) => notice.booking === booking.id && notice.status === "draft",
  );
  if (drafts.length > 0) conflict("existing_draft", "Revise the existing draft before making another");
  return insert(state.notices, id(body.id, "id"), {
    id: id(body.id, "id"),
    booking: booking.id,
    loan: booking.loan,
    label: text(body.label, "label", 100),
    accessNote: text(body.accessNote, "accessNote", 240),
    draftedBy: actor.id,
    status: "draft",
    revision: 1,
  }, "notice");
}

export function reviseNotice(state: DeskState, input: unknown, actor: Actor): Notice {
  const body = fields(input, ["id", "version", "label", "accessNote"]);
  const notice = get(state.notices, id(body.id, "id"), "notice");
  requireVersion(notice.revision, version(body.version), "notice");
  if (notice.status !== "draft") {
    conflict("notice_approved", "Approved copy is retained; start a successor draft");
  }
  if (notice.draftedBy !== actor.id) {
    forbidden("Only the drafting editor can revise the unsigned text");
  }
  notice.label = text(body.label, "label", 100);
  notice.accessNote = text(body.accessNote, "accessNote", 240);
  notice.revision += 1;
  return notice;
}

export function publishNotice(state: DeskState, input: unknown, actor: Actor, at: number): Notice {
  const body = fields(input, ["id", "version"]);
  const notice = get(state.notices, id(body.id, "id"), "notice");
  requireVersion(notice.revision, version(body.version), "notice");
  const booking = get(state.bookings, notice.booking, "booking");
  activeLoan(state, notice.loan);
  if (notice.status !== "draft") conflict("notice_not_draft", "Only draft copy is approved here");
  if (notice.draftedBy === actor.id) forbidden("A different editor must approve the public copy");
  if ((booking.status !== "reserved" && booking.status !== "installed") || at >= booking.interval.end) {
    conflict("booking_inactive", "The notice describes a booking that is no longer active");
  }
  for (const previous of Object.values(state.notices)) {
    if (previous.booking === notice.booking && previous.status === "published") {
      previous.status = "retired";
      previous.retiredReason = "superseded";
      previous.revision += 1;
    }
  }
  notice.status = "published";
  notice.approvedBy = actor.id;
  notice.approvedAt = at;
  notice.revision += 1;
  return notice;
}

export function retireNotice(state: DeskState, input: unknown): Notice {
  const body = fields(input, ["id", "version", "reason"]);
  const notice = get(state.notices, id(body.id, "id"), "notice");
  requireVersion(notice.revision, version(body.version), "notice");
  if (notice.status === "retired") conflict("notice_retired", "Notice was already retired");
  notice.status = "retired";
  notice.retiredReason = text(body.reason, "reason");
  notice.revision += 1;
  return notice;
}

export function noticeVisibility(state: DeskState, notice: Notice, at: number) {
  const booking = get(state.bookings, notice.booking, "booking");
  const room = get(state.rooms, booking.room, "room");
  const loan = get(state.loans, notice.loan, "loan");
  const custody = find(state.custody, notice.loan);
  if (notice.status !== "published") return { visible: false, reason: "approval" } as const;
  if (notice.approvedAt === undefined || at < notice.approvedAt) {
    return { visible: false, reason: "approval" } as const;
  }
  if (loan.status !== "accepted") return { visible: false, reason: "loan" } as const;
  if (openCases(state, loan.id).length > 0) return { visible: false, reason: "hold" } as const;
  if (booking.status !== "installed" || custody?.location !== room.id || !activeAt(booking.interval, at)) {
    return { visible: false, reason: "installation" } as const;
  }
  if (closedAt(state, room, at)) return { visible: false, reason: "closure" } as const;
  return { visible: true, room: room.publicName, until: booking.interval.end } as const;
}

export function publicGuide(state: DeskState, at: number) {
  return Object.values(state.notices).flatMap((notice) => {
    const status = noticeVisibility(state, notice, at);
    if (!status.visible) return [];
    return [{
      id: notice.id,
      room: status.room,
      until: status.until,
      label: notice.label,
      accessNote: notice.accessNote,
    }];
  }).sort((a, b) => a.room.localeCompare(b.room) || a.id.localeCompare(b.id));
}

