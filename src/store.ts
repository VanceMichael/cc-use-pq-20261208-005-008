import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { DeskError, conflict } from "./errors.js";
import { emptyDesk, type Actor, type DeskState } from "./model.js";

interface SnapshotRow {
  revision: number;
  stored: string;
  lastAt: number;
  head: string;
}

interface JournalRow {
  revision: number;
  at: number;
  actorId: string;
  actorRole: string;
  operation: string;
  requestKey: string;
  inputDigest: string;
  stateDigest: string;
  previous: string;
  digest: string;
}

interface CommandResult {
  revision: number;
  replayed: boolean;
  result: unknown;
}

interface StoredResult {
  revision: number;
  actorId: string;
  operation: string;
  inputDigest: string;
  output: string;
}

const startOfChain = "0".repeat(64);
const currentSchema = 1;

export const schema = `
  CREATE TABLE IF NOT EXISTS desk_snapshot (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    revision INTEGER NOT NULL,
    stored TEXT NOT NULL,
    lastAt INTEGER NOT NULL,
    head TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS desk_journal (
    revision INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    actorId TEXT NOT NULL,
    actorRole TEXT NOT NULL,
    operation TEXT NOT NULL,
    requestKey TEXT NOT NULL UNIQUE,
    inputDigest TEXT NOT NULL,
    stateDigest TEXT NOT NULL,
    previous TEXT NOT NULL,
    digest TEXT NOT NULL UNIQUE,
    output TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS desk_journal_actor_revision ON desk_journal(actorId, revision);
  CREATE INDEX IF NOT EXISTS desk_journal_operation_revision ON desk_journal(operation, revision);
`;

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(stableJson).join(",") + "]";
  }
  const data = value as Record<string, unknown>;
  return "{" + Object.keys(data).sort()
    .filter((key) => data[key] !== undefined)
    .map((key) => JSON.stringify(key) + ":" + stableJson(data[key])).join(",") + "}";
}

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function journalHash(row: Omit<JournalRow, "digest">, output: string): string {
  return hash(stableJson({
    revision: row.revision,
    at: row.at,
    actorId: row.actorId,
    actorRole: row.actorRole,
    operation: row.operation,
    requestKey: row.requestKey,
    inputDigest: row.inputDigest,
    stateDigest: row.stateDigest,
    previous: row.previous,
    outputDigest: hash(output),
  }));
}

function sqliteBusy(err: unknown): boolean {
  return err instanceof Error
    && (Object.hasOwn(err, "errcode") && [5, 6].includes(Number((err as { errcode?: number }).errcode)));
}

export class DeskStore {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    try {
      this.db.exec("PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
      const row = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
      if (row.user_version !== 0 && row.user_version !== currentSchema) {
        throw new Error(`Unsupported desk schema: ${row.user_version}`);
      }
      this.transaction(() => {
        this.db.exec(schema);
        this.db.prepare("INSERT OR IGNORE INTO desk_snapshot VALUES (1, 0, ?, 0, ?)").run(
          stableJson(emptyDesk()), startOfChain,
        );
        this.db.exec(`PRAGMA user_version = ${currentSchema}`);
      });
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }

  private transaction<T>(change: () => T, write = true): T {
    let open = false;
    try {
      this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
      open = true;
      const result = change();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      if (open) this.db.exec("ROLLBACK");
      if (sqliteBusy(err)) throw new DeskError(503, "desk_busy", "Desk is busy; retry with the same request key");
      throw err;
    }
  }

  private snapshot(): SnapshotRow {
    return this.db.prepare(
      "SELECT revision, stored, lastAt, head FROM desk_snapshot WHERE singleton = 1",
    ).get() as unknown as SnapshotRow;
  }

  read<T>(read: (state: DeskState, revision: number, lastAt: number) => T): T {
    const current = this.snapshot();
    return read(JSON.parse(current.stored) as DeskState, current.revision, current.lastAt);
  }

  apply(
    requestKey: string, actor: Actor, operation: string, input: unknown, clock: () => number,
    mutate: (state: DeskState, at: number) => unknown,
  ): CommandResult {
    const inputDigest = hash(stableJson(input));
    return this.transaction(() => {
      const stored = this.db.prepare(
        "SELECT revision, actorId, operation, inputDigest, output FROM desk_journal WHERE requestKey = ?",
      ).get(requestKey) as unknown as StoredResult | undefined;
      if (stored) {
        if (stored.actorId !== actor.id || stored.inputDigest !== inputDigest || stored.operation !== operation) {
          conflict("request_key_reused", "Request key is already bound to a different command");
        }
        return { revision: stored.revision, replayed: true, result: JSON.parse(stored.output) };
      }
      const snapshot = this.snapshot();
      const at = clock();
      if (!Number.isSafeInteger(at) || at < snapshot.lastAt) {
        conflict("clock_regressed", "Desk clock moved behind its last signed operation");
      }
      const state = JSON.parse(snapshot.stored) as DeskState;
      const result = mutate(state, at);
      const output = stableJson(result);
      const serialized = stableJson(state);
      const entry = {
        revision: snapshot.revision + 1,
        at,
        actorId: actor.id,
        actorRole: actor.role,
        operation,
        requestKey,
        inputDigest,
        stateDigest: hash(serialized),
        previous: snapshot.head,
      };
      const head = journalHash(entry, output);
      this.db.prepare(
        `INSERT INTO desk_journal (
          revision, at, actorId, actorRole, operation, requestKey, inputDigest, stateDigest,
          previous, digest, output
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(entry.revision, at, actor.id, actor.role, operation, requestKey, inputDigest,
        entry.stateDigest, snapshot.head, head, output);
      this.db.prepare(
        "UPDATE desk_snapshot SET revision = ?, stored = ?, lastAt = ?, head = ? WHERE singleton = 1",
      ).run(entry.revision, serialized, at, head);
      return { revision: entry.revision, replayed: false, result };
    });
  }

  history(options: { after: number; through?: number; limit: number; actor?: string; operation?: string }) {
    return this.transaction(() => {
      const top = this.snapshot().revision;
      const through = options.through ?? top;
      if (through > top || options.after > through) {
        throw new DeskError(400, "invalid_cursor", "Cursor is outside the signed journal");
      }
      const where = ["revision > ?", "revision <= ?"];
      const args: (number | string)[] = [options.after, through];
      if (options.actor) {
        where.push("actorId = ?");
        args.push(options.actor);
      }
      if (options.operation) {
        where.push("operation = ?");
        args.push(options.operation);
      }
      const rows = this.db.prepare(
        `SELECT revision, at, actorId, actorRole, operation, inputDigest, stateDigest, previous, digest
          FROM desk_journal WHERE ${where.join(" AND ")} ORDER BY revision LIMIT ?`,
      ).all(...args, options.limit + 1);
      const more = rows.length > options.limit;
      const items = rows.slice(0, options.limit);
      return { through, items, next: more ? items.at(-1)?.revision : null };
    }, false);
  }

  inspectJournal() {
    return this.transaction(() => {
      const snapshot = this.snapshot();
      const rows = this.db.prepare(
        "SELECT * FROM desk_journal ORDER BY revision",
      ).iterate() as unknown as Iterable<JournalRow & { output: string }>;
      let previous = startOfChain;
      let revision = 0;
      let lastAt = 0;
      let stateDigest = hash(stableJson(emptyDesk()));
      for (const row of rows) {
        const { digest, output, ...body } = row;
        if (body.revision !== revision + 1 || body.previous !== previous || body.at < lastAt
            || journalHash(body, output) !== digest) {
          return { valid: false, revision: body.revision, reason: "journal_chain" };
        }
        previous = digest;
        revision = body.revision;
        lastAt = body.at;
        stateDigest = body.stateDigest;
      }
      if (snapshot.revision !== revision || snapshot.head !== previous
          || snapshot.lastAt !== lastAt || hash(snapshot.stored) !== stateDigest) {
        return { valid: false, revision, reason: "snapshot_binding" };
      }
      return { valid: true, revision, tail: previous };
    }, false);
  }
}

