import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ActorDirectory } from "./actors.js";
import { createDeskServer } from "./http.js";
import { DeskStore } from "./store.js";

function argumentsFrom(args: string[]) {
  const allowed = new Set(["--db", "--actors", "--port"]);
  const result = new Map<string, string>();
  for (let idx = 0; idx < args.length; idx += 2) {
    const key = args[idx];
    const value = args[idx + 1];
    if (!key || !allowed.has(key) || !value || value.startsWith("--") || result.has(key)) {
      throw new Error("Use --db <file> --actors <file> [--port <number>]");
    }
    result.set(key, value);
  }
  const actors = result.get("--actors");
  const db = result.get("--db");
  const portText = result.get("--port") ?? "8787";
  const port = Number(portText);
  if (!actors || !db || !/^\d+$/.test(portText) || !Number.isSafeInteger(port) || port < 0 || port > 65_535) {
    throw new Error("Use --db <file> --actors <file> [--port <number>]");
  }
  return { actors: resolve(actors), db: resolve(db), port };
}

function main() {
  const options = argumentsFrom(process.argv.slice(2));
  const actors = new ActorDirectory(JSON.parse(readFileSync(options.actors, "utf8")));
  const store = new DeskStore(options.db);
  const server = createDeskServer({
    store,
    actors,
    onError: (err) => console.error("Desk command failed", err instanceof Error ? err.message : "unknown error"),
  });
  const close = () => server.close(() => store.close());
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  server.once("error", (err) => {
    store.close();
    console.error("Desk could not listen", err.message);
    process.exitCode = 1;
  });
  server.listen(options.port, "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string") {
      console.log(`Exhibition desk listening on 127.0.0.1:${address.port}`);
    }
  });
}

try {
  main();
} catch (err) {
  console.error("Desk startup failed", err instanceof Error ? err.message : "unknown error");
  process.exitCode = 1;
}

