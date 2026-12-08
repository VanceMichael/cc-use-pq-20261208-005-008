import assert from "node:assert/strict";
import { accepted, createHarness, installExhibit, leg } from "./setup.mjs";

const h = await createHarness();
try {
  await installExhibit(h);
  const guide = await h.get("/guide");
  assert.deepEqual(guide.data.exhibits.map((item) => item.room), ["River Gallery"]);
  await accepted(h, "issue-transfer", "registrar", leg("remove-a", "removal", { booking: "slot-a" }));
  await accepted(h, "dispatch-transfer", "gallery", { id: "remove-a", version: 1 });
  const removal = await h.get("/desk/queue/staging", "staging");
  assert.equal(removal.data.incoming[0].transfer, "remove-a");
  assert.deepEqual((await h.get("/guide")).data.exhibits, []);
  await h.reopen();
  const durable = await h.get("/desk/queue/staging", "staging");
  assert.equal(durable.data.incoming[0].transfer, "remove-a");
  const completed = await accepted(h, "receive-transfer", "staging", {
    id: "remove-a", version: 2, seal: "Seal-014",
  });
  assert.equal(completed.disposition, "received");
  assert.equal(completed.leg.to, "staging");
  const integrity = await h.get("/desk/integrity", "lead");
  assert.equal(integrity.data.valid, true);
  console.log(JSON.stringify({
    installed: guide.data.exhibits,
    removalRecovered: durable.data.incoming[0].transfer,
    receivedAtStaging: completed.leg.id,
    journal: integrity.data,
  }));
} finally {
  await h.close();
}

