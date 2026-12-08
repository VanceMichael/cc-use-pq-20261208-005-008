import assert from "node:assert/strict";
import { test } from "node:test";
import { accepted, booking, createHarness, installExhibit, leg, loan, room, stockExhibit, time } from "./setup.mjs";

test("audience notice needs approved copy, received installation, and open room", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  await stockExhibit(h);
  let guide = await h.get("/guide");
  assert.deepEqual(guide.data.exhibits, []);
  h.tick("02:00");
  await accepted(h, "issue-transfer", "registrar", leg("install-a", "installation", { booking: "slot-a" }));
  await accepted(h, "dispatch-transfer", "staging", { id: "install-a", version: 1 });
  guide = await h.get("/guide");
  assert.deepEqual(guide.data.exhibits, []);
  let view = await h.get("/desk/queue/staging", "staging");
  assert.equal(view.data.retained[0].awaitingReceipt, true);
  const arriving = await h.get("/desk/queue/room-river", "gallery");
  assert.deepEqual(arriving.data.incoming.map((item) => item.transfer), ["install-a"]);
  await accepted(h, "receive-transfer", "gallery", { id: "install-a", version: 2, seal: "Seal-014" });
  guide = await h.get("/guide");
  assert.deepEqual(guide.data.exhibits.map((item) => [item.id, item.room]), [["notice-a", "River Gallery"]]);
  assert.equal(JSON.stringify(guide.data).includes("Seal-014"), false);
  assert.equal(JSON.stringify(guide.data).includes("LAB-014"), false);

  await accepted(h, "close-room", "planner", {
    id: "close-a",
    room: "room-river",
    roomVersion: 1,
    startsAt: time("02:20"),
    endsAt: time("03:20"),
    reason: "Temporary gallery power work",
  });
  h.tick("02:20");
  assert.deepEqual((await h.get("/guide")).data.exhibits, []);
  const status = await h.get("/desk/notice/notice-a", "editor");
  assert.deepEqual(status.data.visibility, { visible: false, reason: "closure" });
  const tally = await h.get("/desk/tally", "lead");
  assert.deepEqual(tally.data.tally.installed, ["tree-a"]);
  const assignments = await h.get("/desk/worklist", "gallery");
  assert.deepEqual(assignments.data.assignments.map((item) => item.kind), ["closed_installation"]);
  await accepted(h, "release-room", "planner", { id: "close-a", roomVersion: 2 });
  assert.equal((await h.get("/guide")).data.exhibits.length, 1);
  assert.equal((await h.get("/desk/notice/notice-a", "editor")).data.notice.revision, 2);
});

test("seal mismatch retains sender custody and lead can clear a referred case", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  await accepted(h, "enroll-loan", "registrar", loan());
  await accepted(h, "issue-transfer", "registrar", leg("arrive-a", "arrival"));
  await accepted(h, "dispatch-transfer", "garden", { id: "arrive-a", version: 1 });
  const wrongDesk = await h.cmd("receive-transfer", "gallery", {
    id: "arrive-a", version: 2, seal: "Seal-014",
  });
  assert.equal(wrongDesk.status, 403);
  const incident = await accepted(h, "receive-transfer", "staging", {
    id: "arrive-a", version: 2, seal: "Seal-444",
  });
  assert.equal(incident.disposition, "held");
  let record = await h.get("/desk/loan/tree-a", "lead");
  assert.equal(record.data.custody.location, "lender-cedar");
  assert.equal(record.data.pending.status, "departed");
  assert.equal(record.data.cases.length, 1);
  assert.match(record.data.cases[0].facts, /Seal-444/);
  const repeated = await accepted(h, "receive-transfer", "staging", {
    id: "arrive-a", version: 2, seal: "Seal-555",
  });
  assert.equal(repeated.caseId, incident.caseId);
  const blocked = await h.cmd("receive-transfer", "staging", {
    id: "arrive-a", version: 2, seal: "Seal-014",
  });
  assert.equal(blocked.data.error.code, "loan_on_hold");
  await accepted(h, "decide-case", "registrar", {
    id: incident.caseId,
    version: 1,
    decision: "referred",
    resolution: "Lead must read signed carrier record",
  });
  const cannotClear = await h.cmd("decide-case", "registrar", {
    id: incident.caseId,
    version: 2,
    decision: "cleared",
    resolution: "Clerk requested closure",
  });
  assert.equal(cannotClear.status, 403);
  await accepted(h, "decide-case", "lead", {
    id: incident.caseId,
    version: 2,
    decision: "cleared",
    resolution: "Original seal checked against signed paperwork",
  });
  await accepted(h, "receive-transfer", "staging", {
    id: "arrive-a", version: 2, seal: "Seal-014",
  });
  record = await h.get("/desk/loan/tree-a", "registrar");
  assert.equal(record.data.custody.location, "staging");
  assert.equal(record.data.pending, undefined);
  assert.equal(record.data.cases[0].status, "cleared");
  assert.equal(record.data.cases[0].resolvedBy, "lead");
});

test("closure after dispatch allows a signed return to staging without publishing", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  await stockExhibit(h);
  h.tick("02:15");
  await accepted(h, "issue-transfer", "registrar", leg("install-a", "installation", { booking: "slot-a" }));
  await accepted(h, "dispatch-transfer", "staging", { id: "install-a", version: 1 });
  await accepted(h, "close-room", "planner", {
    id: "close-a",
    room: "room-river",
    roomVersion: 1,
    startsAt: time("02:10"),
    endsAt: time("04:00"),
    reason: "Door repair",
  });
  const failed = await h.cmd("receive-transfer", "gallery", {
    id: "install-a", version: 2, seal: "Seal-014",
  });
  assert.equal(failed.data.error.code, "room_closed");
  const cancellation = await h.cmd("cancel-booking", "planner", { id: "slot-a", version: 1 });
  assert.equal(cancellation.data.error.code, "booking_bound");
  await accepted(h, "refuse-transfer", "gallery", {
    id: "install-a", version: 2, reason: "Gallery closed before acceptance",
  });
  const inbound = await h.get("/desk/queue/staging", "staging");
  assert.deepEqual(inbound.data.returnedToSender, ["install-a"]);
  const another = await h.cmd("issue-transfer", "registrar", leg("install-b", "installation", { booking: "slot-a" }));
  assert.equal(another.data.error.code, "transfer_pending");
  await accepted(h, "receive-back", "staging", {
    id: "install-a", version: 3, seal: "Seal-014",
  });
  const state = await h.get("/desk/loan/tree-a", "registrar");
  assert.equal(state.data.custody.receipt, "install-a");
  assert.equal(state.data.bookings[0].status, "reserved");
  assert.deepEqual((await h.get("/guide")).data.exhibits, []);
  assert.deepEqual((await h.get("/desk/tally", "lead")).data.tally.transfersAwaitingReceipt, []);
});

test("removal empties the guide before the return receipt and review closes the lender statement", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  await installExhibit(h);
  const premature = await h.cmd("prepare-return-review", "registrar", {
    id: "close-a", loan: "tree-a", memo: "Proposed before loading",
  });
  assert.equal(premature.data.error.code, "loan_in_circulation");
  await accepted(h, "issue-transfer", "registrar", leg("remove-a", "removal", { booking: "slot-a" }));
  await accepted(h, "dispatch-transfer", "gallery", { id: "remove-a", version: 1 });
  assert.deepEqual((await h.get("/guide")).data.exhibits, []);
  assert.deepEqual((await h.get("/desk/tally", "lead")).data.tally.installed, []);
  await accepted(h, "receive-transfer", "staging", { id: "remove-a", version: 2, seal: "Seal-014" });
  await accepted(h, "issue-transfer", "registrar", leg("return-a", "return"));
  await accepted(h, "dispatch-transfer", "staging", { id: "return-a", version: 1 });
  await accepted(h, "receive-transfer", "garden", { id: "return-a", version: 2, seal: "Seal-014" });
  const preReview = await h.get("/desk/statement/lender-cedar", "registrar");
  assert.equal(preReview.data.closed.length, 0);
  assert.deepEqual(preReview.data.unreviewed.map((item) => item.loan), ["tree-a"]);
  const draft = await accepted(h, "prepare-return-review", "registrar", {
    id: "close-a", loan: "tree-a", memo: "Match return receipt to registered lender",
  });
  assert.deepEqual(draft.history.transfers, ["arrive-a", "install-a", "remove-a", "return-a"]);
  await accepted(h, "decide-return-review", "lead", {
    id: "close-a", version: 1, decision: "signed", note: "Receipt and closure checked",
  });
  const settled = await h.get("/desk/statement/lender-cedar", "registrar");
  assert.equal(settled.data.unreviewed.length, 0);
  assert.deepEqual(settled.data.closed.map((item) => item.receipt), ["return-a"]);
  const tally = await accepted(h, "file-tally", "lead", { id: "daily-a", day: "2026-12-09" });
  assert.deepEqual(tally.returned, ["tree-a"]);
  assert.equal(tally.loans, 0);
});

test("booking capacity uses concurrent occupancy and respects adjacent intervals", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  await accepted(h, "register-room", "planner", room({ capacity: 4 }));
  await accepted(h, "enroll-loan", "registrar", loan());
  await accepted(h, "enroll-loan", "registrar", loan({ id: "tree-b", inventoryLabel: "LAB-015" }));
  await accepted(h, "enroll-loan", "registrar", loan({ id: "tree-c", inventoryLabel: "LAB-016", footprint: 3 }));
  await accepted(h, "reserve-space", "planner", booking({ endsAt: time("03:00") }));
  await accepted(h, "reserve-space", "planner", booking({
    id: "slot-b", loan: "tree-b", startsAt: time("03:00"), endsAt: time("04:00"),
  }));
  const result = await h.cmd("reserve-space", "planner", booking({
    id: "slot-c", loan: "tree-c", startsAt: time("02:20"), endsAt: time("03:20"),
  }));
  assert.equal(result.data.error.code, "room_capacity");
  assert.equal(result.data.error.details.used, 2);
  await accepted(h, "cancel-booking", "planner", { id: "slot-b", version: 1 });
  await accepted(h, "reserve-space", "planner", booking({
    id: "slot-c", loan: "tree-c", startsAt: time("03:00"), endsAt: time("04:00"),
  }));
  const query = new URLSearchParams({ start: time("02:00"), end: time("04:00") });
  const slots = await h.get(`/desk/room/room-river?${query}`, "planner");
  assert.equal(slots.data.occupied.peak, 3);
  assert.deepEqual(slots.data.activeBookings, ["slot-a", "slot-c"]);
});

