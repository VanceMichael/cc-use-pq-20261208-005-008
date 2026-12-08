import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { ActorDirectory } from "./actors.js";
import { commandFor } from "./commands.js";
import { bad, DeskError, missing } from "./errors.js";
import { object } from "./input.js";
import { guide, staffQuery } from "./queries.js";
import type { DeskStore } from "./store.js";

const maxBody = 16_384;
const keyCheck = /^[A-Za-z0-9][A-Za-z0-9._-]{7,95}$/;

async function requestBody(req: IncomingMessage): Promise<unknown> {
  const media = req.headers["content-type"];
  if (!media || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(media)) {
    throw new DeskError(415, "expected_json", "Command requires a UTF-8 JSON object");
  }
  if (Number(req.headers["content-length"]) > maxBody) {
    throw new DeskError(413, "body_too_large", "Command exceeds the maximum body size");
  }
  let size = 0;
  const chunks: Buffer[] = [];
  // Do not destroy the request on iterator return before sending the 413.
  for await (const bytes of req.iterator({ destroyOnReturn: false })) {
    size += bytes.length;
    if (size > maxBody) {
      throw new DeskError(413, "body_too_large", "Command exceeds the maximum body size");
    }
    chunks.push(bytes);
  }
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
    return object(JSON.parse(decoded));
  } catch (err) {
    if (err instanceof DeskError) throw err;
    bad("Invalid UTF-8 or JSON in command");
  }
}

function send(res: ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

interface ServerOptions {
  store: DeskStore;
  actors: ActorDirectory;
  clock?: () => number;
  onError?: (error: unknown) => void;
}

export function createDeskServer({ store, actors, clock = Date.now, onError }: ServerOptions) {
  const server = createServer({
    requestTimeout: 15_000,
    keepAliveTimeout: 3_000,
    maxHeaderSize: 8_192,
  }, (req, res) => {
    void (async () => {
      try {
        const raw = req.url || "/";
        if (!raw.startsWith("/") || raw.startsWith("//") || /[%\\]/.test(raw.split("?")[0] ?? "")) {
          bad("Request path must use literal ASCII identifiers");
        }
        const url = new URL(raw, "http://desk.local");
        if (req.method === "GET" && url.pathname === "/health") {
          if (url.search) bad("Health endpoint takes no query");
          send(res, 200, { ready: true });
          return;
        }
        if (req.method === "GET" && url.pathname === "/guide") {
          send(res, 200, guide(store, url.searchParams, clock));
          return;
        }
        if (url.pathname.startsWith("/desk/")) {
          const actor = actors.identify(req.headers.authorization);
          const path = url.pathname.slice("/desk/".length).split("/");
          if (req.method === "GET") {
            send(res, 200, staffQuery(store, path, url.searchParams, actor, clock));
            return;
          }
          if (req.method === "POST" && path.length === 2 && path[0] === "action" && path[1]) {
            const operation = path[1];
            const handler = commandFor(operation, actor);
            if (url.search) bad("Command endpoints do not take query parameters");
            const key = req.headers["idempotency-key"];
            if (typeof key !== "string" || !keyCheck.test(key)) {
              bad("Set Idempotency-Key to a unique identifier of 8 to 96 characters");
            }
            const input = await requestBody(req);
            const result = store.apply(key, actor, operation, input, clock, (state, at) => {
              return handler(state, input, actor, at);
            });
            send(res, 200, result);
            return;
          }
        }
        missing("endpoint", url.pathname);
      } catch (err) {
        if (res.destroyed) return;
        if (err instanceof DeskError) {
          send(res, err.status, { error: { code: err.code, message: err.message, details: err.details } });
          return;
        }
        try {
          onError?.(err);
        } finally {
          send(res, 500, { error: { code: "internal_error", message: "The desk could not complete the request" } });
        }
      }
    })();
  });
  server.headersTimeout = 10_000;
  return server;
}

