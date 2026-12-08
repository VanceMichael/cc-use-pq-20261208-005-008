import assert from "node:assert/strict";
import { test } from "node:test";
import { accepted, createHarness, installExhibit, leg, loan, room, stockExhibit, time } from "./setup.mjs";

test("a missing exhibit in a count freezes visible and physical operations until cleared", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  await installExhibit(h);
  await accepted(h, "start-round", "gallery", {
    id: "gallery-check", loans: ["tree-a"], due: time("05:00"),
  });
  const early = await h.cmd("finish-round", "gallery", { id: "gallery-check", version: 1 });
  assert.deepEqual(early.data.error.details, ["tree-a"]);
  const observation = await accepted(h, "record-observation", "gallery", {
    id: "gallery-check",
    version: 1,
    loan: "tree-a",
    result: "missing",
    note: "Crate absent at designated point",
  });
  assert.equal(observation.status, "open");
  assert.ok(observation.items[0].caseId);
  const caseId = observation.items[0].caseId;
  assert.deepEqual((await h.get("/guide")).data.exhibits, []);
  const requested = await h.cmd("issue-transfer", "registrar", leg("remove-a", "removal", { booking: "slot-a" }));
  assert.equal(requested.data.error.code, "loan_on_hold");
  await accepted(h, "finish-round", "gallery", { id: "gallery-check", version: 2 });
  await accepted(h, "decide-case", "lead", {
    id: caseId,
    version: 1,
    decision: "cleared",
    resolution: "Duty lead physically confirmed original label at the bay",
  });
  const view = await h.get("/desk/round/gallery-check", "gallery");
  assert.equal(view.data.round.items[0].result, "missing");
  assert.equal(view.data.findings[0].status, "cleared");
  assert.equal((await h.get("/guide")).data.exhibits.length, 1);
});

test("inventory observation distinguishes a signed departure from a missing item", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  await stockExhibit(h);
  await accepted(h, "start-round", "staging", {
    id: "staging-check", loans: ["tree-a"], due: time("04:30"),
  });
  h.tick("02:00");
  await accepted(h, "issue-transfer", "registrar", leg("install-a", "installation", { booking: "slot-a" }));
  await accepted(h, "dispatch-transfer", "staging", { id: "install-a", version: 1 });
  const wrong = await h.cmd("record-observation", "staging", {
    id: "staging-check", version: 1, loan: "tree-a", result: "missing", note: "Crate not found",
  });
  assert.equal(wrong.data.error.code, "custody_changed");
  await accepted(h, "record-observation", "staging", {
    id: "staging-check", version: 1, loan: "tree-a", result: "moved", note: "Transfer signed during round",
  });
  const report = await h.get("/desk/round/staging-check", "staging");
  assert.equal(report.data.round.items[0].result, "moved");
  assert.deepEqual(report.data.findings, []);
  assert.deepEqual(report.data.outstanding, []);
});

test("restricted queue and changed duties require a new handover version", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  await stockExhibit(h);
  const initial = await accepted(h, "offer-handover", "staging", {
    id: "shift-a", incoming: "staging-next", respondBy: time("03:00"), memo: "Morning count",
  });
  assert.equal(initial.scope.retaining[0].loan, "tree-a");
  assert.equal((await h.get("/desk/handover/shift-a", "gallery")).status, 403);
  assert.equal((await h.get("/desk/queue/staging", "gallery")).status, 403);
  await accepted(h, "start-round", "staging", { id: "check-a", loans: ["tree-a"], due: time("03:15") });
  const changed = await h.cmd("answer-handover", "staging-next", {
    id: "shift-a", version: 1, accept: true, response: "Take custody",
  });
  assert.equal(changed.data.error.code, "duties_changed");
  assert.deepEqual(changed.data.error.details.countSheets.added, ["check-a"]);
  await accepted(h, "refresh-handover", "staging", {
    id: "shift-a", version: 1, memo: "Include the new scheduled count",
  });
  const stale = await h.cmd("answer-handover", "staging-next", {
    id: "shift-a", version: 1, accept: true, response: "Read old duties",
  });
  assert.equal(stale.data.error.code, "stale_version");
  await accepted(h, "answer-handover", "staging-next", {
    id: "shift-a", version: 2, accept: true, response: "Count now included",
  });
  const saved = await h.get("/desk/handover/shift-a", "lead");
  assert.deepEqual(saved.data.handover.scope.countSheets, ["check-a"]);
  assert.equal(saved.data.handover.status, "accepted");
  assert.equal((await h.get("/desk/queue/staging", "staging")).data.openHandover, undefined);
});

test("simultaneous duplicate commands and restart retain a single signed state change", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  const key = "idempotency-enroll-a";
  const results = await Promise.all(Array.from({ length: 4 }, () =>
    h.cmd("enroll-loan", "registrar", loan(), { key })));
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200, 200]);
  assert.equal(results.filter((r) => !r.data.replayed).length, 1);
  assert.ok(results.every((r) => r.data.revision === 1));
  await h.reopen();
  const replay = await h.cmd("enroll-loan", "registrar", loan(), { key });
  assert.equal(replay.data.replayed, true);
  const conflict = await h.cmd("enroll-loan", "registrar", loan({ footprint: 3 }), { key });
  assert.equal(conflict.data.error.code, "request_key_reused");
  const integrity = await h.get("/desk/integrity", "lead");
  assert.equal(integrity.data.valid, true);
  assert.equal(integrity.data.revision, 1);
  const record = await h.get("/desk/loan/tree-a", "registrar");
  assert.equal(record.data.loan.footprint, 2);
  assert.deepEqual(h.exceptions, []);
});

test("journal cursor remains tied to the original upper revision while new commands arrive", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  await accepted(h, "register-room", "planner", room());
  await accepted(h, "enroll-loan", "registrar", loan());
  const first = await h.get("/desk/journal?limit=1", "lead");
  assert.equal(first.data.through, 2);
  assert.equal(first.data.next, 1);
  await accepted(h, "enroll-loan", "registrar", loan({ id: "tree-b", inventoryLabel: "Second" }));
  const next = await h.get("/desk/journal?after=1&through=2&limit=1", "lead");
  assert.deepEqual(next.data.items.map((entry) => entry.revision), [2]);
  assert.equal(next.data.next, null);
  const filtered = await h.get("/desk/journal?actor=registrar&operation=enroll-loan", "lead");
  assert.deepEqual(filtered.data.items.map((entry) => entry.revision), [2, 3]);
  const badQuery = await h.get("/desk/journal?after=9&through=2", "lead");
  assert.equal(badQuery.data.error.code, "invalid_cursor");
  h.database.prepare("UPDATE desk_journal SET output = ? WHERE revision = 2").run('{"tampered":true}');
  const badIntegrity = await h.get("/desk/integrity", "lead");
  assert.deepEqual(badIntegrity.data, { valid: false, revision: 2, reason: "journal_chain" });
});

test("failed mutations preserve state and malformed requests never append a journal entry", async (t) => {
  const h = await createHarness();
  t.after(() => h.close());
  await accepted(h, "register-room", "planner", room());
  const unknown = await h.cmd("constructor", "lead", {});
  assert.equal(unknown.status, 404);
  const invalid = await h.cmd("enroll-loan", "registrar", "{wrong json", { raw: true });
  assert.equal(invalid.data.error.code, "invalid_input");
  const forbidden = await h.cmd("enroll-loan", "editor", loan());
  assert.equal(forbidden.status, 403);
  const unknownField = await h.cmd("enroll-loan", "registrar", { ...loan(), internal: "false" });
  assert.equal(unknownField.status, 400);
  const unsupported = await h.cmd("enroll-loan", "registrar", loan(), {
    headers: { "content-type": "text/plain" },
  });
  assert.equal(unsupported.status, 415);
  const denied = await h.get("/desk/tally");
  assert.equal(denied.status, 401);
  const integrity = await h.get("/desk/integrity", "lead");
  assert.equal(integrity.data.revision, 1);
  assert.equal(integrity.data.valid, true);
});

