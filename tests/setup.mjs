import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActorDirectory } from "../dist/actors.js";
import { createDeskServer } from "../dist/http.js";
import { DeskStore } from "../dist/store.js";

const actors = [
  { id: "planner", role: "planner" },
  { id: "registrar", role: "registrar" },
  { id: "garden", role: "desk", location: "lender-cedar" },
  { id: "staging", role: "desk", location: "staging" },
  { id: "staging-next", role: "desk", location: "staging" },
  { id: "gallery", role: "desk", location: "room-river" },
  { id: "editor", role: "editor" },
  { id: "lead", role: "lead" },
].map((actor) => ({ ...actor, token: `synthetic-test-token-for-${actor.id}` }));

export const time = (hhmm) => `2026-12-09T${hhmm}:00Z`;
export const at = (hhmm) => Date.parse(time(hhmm));
export const room = (overrides = {}) => ({
  id: "room-river",
  name: "River Exhibit Room",
  publicName: "River Gallery",
  opensAt: time("01:00"),
  closesAt: time("14:00"),
  bands: ["standard", "buffered"],
  capacity: 5,
  ...overrides,
});
export const loan = (overrides = {}) => ({
  id: "tree-a",
  lender: "lender-cedar",
  displayName: "Loan 014",
  inventoryLabel: "LAB-014",
  startsAt: time("01:00"),
  endsAt: time("13:00"),
  returnBy: time("15:00"),
  conditionBand: "buffered",
  footprint: 2,
  handlingNotes: "Keep crate label intact",
  ...overrides,
});
export const booking = (overrides = {}) => ({
  id: "slot-a",
  loan: "tree-a",
  room: "room-river",
  roomVersion: 1,
  startsAt: time("02:00"),
  endsAt: time("08:00"),
  ...overrides,
});
export const leg = (id, purpose, options = {}) => ({
  id,
  loan: "tree-a",
  purpose,
  carrier: "carrier-day",
  seal: "Seal-014",
  receiveBy: time("06:00"),
  ...options,
});

export async function createHarness() {
  const dir = mkdtempSync(join(tmpdir(), "garden-desk-"));
  const filename = join(dir, "desk.sqlite");
  let clock = at("01:00");
  let backend = new DeskStore(filename);
  let server;
  let base;
  let count = 1;
  const exceptions = [];
  async function start() {
    server = createDeskServer({
      store: backend,
      actors: new ActorDirectory(actors),
      clock: () => clock,
      onError: (err) => exceptions.push(err),
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${server.address().port}`;
  }
  async function request(path, actor, payload, options = {}) {
    const credential = actors.find((entry) => entry.id === actor)?.token;
    const headers = { ...(credential ? { authorization: `Bearer ${credential}` } : {}) };
    if (payload !== undefined) {
      headers["content-type"] = "application/json";
      headers["idempotency-key"] = options.key ?? `test-request-${count++}`;
    }
    const response = await fetch(base + path, {
      method: payload === undefined ? "GET" : "POST",
      headers: { ...headers, ...options.headers },
      body: payload === undefined ? undefined : (options.raw ? payload : JSON.stringify(payload)),
    });
    return { status: response.status, data: await response.json() };
  }
  await start();
  return {
    tick(value) {
      clock = at(value);
    },
    request,
    get: (path, actor) => request(path, actor),
    cmd: (operation, actor, payload, options) => request("/desk/action/" + operation, actor, payload, options),
    get database() {
      return backend.db;
    },
    exceptions,
    async reopen() {
      await new Promise((resolve) => server.close(resolve));
      backend.close();
      backend = new DeskStore(filename);
      await start();
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      backend.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function accepted(h, operation, actor, input) {
  const result = await h.cmd(operation, actor, input);
  if (result.status !== 200) throw Error(`${operation} failed: ${JSON.stringify(result)}`);
  return result.data.result;
}

export async function stockExhibit(h) {
  await accepted(h, "register-room", "planner", room());
  await accepted(h, "enroll-loan", "registrar", loan());
  await accepted(h, "reserve-space", "planner", booking());
  await accepted(h, "draft-notice", "editor", {
    id: "notice-a",
    booking: "slot-a",
    label: "River Exhibit Loan",
    accessNote: "Enter through the east gallery",
  });
  await accepted(h, "publish-notice", "lead", {
    id: "notice-a",
    version: 1,
  });
  await accepted(h, "issue-transfer", "registrar", leg("arrive-a", "arrival"));
  await accepted(h, "dispatch-transfer", "garden", { id: "arrive-a", version: 1 });
  await accepted(h, "receive-transfer", "staging", { id: "arrive-a", version: 2, seal: "Seal-014" });
}

export async function installExhibit(h) {
  await stockExhibit(h);
  h.tick("02:00");
  await accepted(h, "issue-transfer", "registrar", leg("install-a", "installation", { booking: "slot-a" }));
  await accepted(h, "dispatch-transfer", "staging", { id: "install-a", version: 1 });
  await accepted(h, "receive-transfer", "gallery", { id: "install-a", version: 2, seal: "Seal-014" });
}

