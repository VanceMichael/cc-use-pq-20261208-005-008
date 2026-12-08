import { bad, forbidden, missing } from "./errors.js";
import { id, instant, window } from "./input.js";
import { validOperation } from "./commands.js";
import { loanView } from "./loan.js";
import type { Actor } from "./model.js";
import { noticeVisibility, publicGuide } from "./notice.js";
import { availability } from "./space.js";
import { handoverView, pendingHandover } from "./handover.js";
import { lenderStatement } from "./closeout.js";
import { worklist } from "./worklist.js";
import { get } from "./state.js";
import { roundView } from "./rounds.js";
import { deskQueue, liveTally } from "./tally.js";
import type { DeskStore } from "./store.js";

function distinctParams(query: URLSearchParams, allowed: string[]): void {
  for (const name of query.keys()) {
    if (!allowed.includes(name) || query.getAll(name).length !== 1) {
      bad(`Unsupported or repeated query parameter ${name}`);
    }
  }
}

function cursor(value: string | null, name: string, fallback?: number): number | undefined {
  if (value === null) return fallback;
  if (!/^\d{1,9}$/.test(value)) bad(`Invalid ${name}`);
  return Number(value);
}

export function guide(store: DeskStore, query: URLSearchParams, clock: () => number) {
  distinctParams(query, []);
  return store.read((state, _, lastAt) => {
    const asOf = Math.max(lastAt, clock());
    return { asOf, exhibits: publicGuide(state, asOf) };
  });
}

export function staffQuery(store: DeskStore, path: string[], query: URLSearchParams, actor: Actor, clock: () => number) {
  const [section, key] = path;
  if (section === "journal" && path.length === 1) {
    if (actor.role !== "lead") forbidden("Only leads can inspect the signed journal");
    distinctParams(query, ["after", "through", "limit", "actor", "operation"]);
    const actorFilter = query.get("actor");
    const operation = query.get("operation");
    if (operation && !validOperation(operation)) bad("Unknown operation filter");
    const limit = cursor(query.get("limit"), "limit", 25) ?? 25;
    if (limit <= 0 || limit > 100) bad("limit must be between 1 and 100");
    return store.history({
      after: cursor(query.get("after"), "after", 0) ?? 0,
      through: cursor(query.get("through"), "through"),
      limit,
      actor: actorFilter === null ? undefined : id(actorFilter, "actor"),
      operation: operation ?? undefined,
    });
  }
  if (section === "integrity" && path.length === 1) {
    if (actor.role !== "lead") forbidden("Only leads can verify the signed journal");
    distinctParams(query, []);
    return store.inspectJournal();
  }
  return store.read((state, revision, lastAt) => {
    const at = Math.max(lastAt, clock());
    if (section === "room" && path.length === 2 && key) {
      distinctParams(query, ["start", "end"]);
      return { revision, ...availability(state, id(key, "room"), window(query.get("start"), query.get("end"))) };
    }
    if (section === "worklist" && path.length === 1) {
      distinctParams(query, ["through"]);
      if (actor.role !== "lead" && actor.role !== "desk") forbidden("Only desk operators and leads can see assignments");
      const through = query.get("through") === null ? at : instant(query.get("through"), "through");
      if (through < at || through > at + 7 * 86_400_000) bad("Worklist spans the current time and the next seven days");
      return { revision, ...worklist(state, at, through, actor.location) };
    }
    distinctParams(query, []);
    if (section === "loan" && path.length === 2 && key) {
      if (!["registrar", "lead"].includes(actor.role)) {
        forbidden("Only registrars and leads may read full loan records");
      }
      return { revision, ...loanView(state, id(key, "loan"), at) };
    }
    if (section === "queue" && path.length === 2 && key) {
      if (actor.role !== "lead" && actor.location !== key) {
        forbidden("A desk sees only the queue at its own location");
      }
      return { revision, ...deskQueue(state, id(key, "location"), at), openHandover: pendingHandover(state, key, at) };
    }
    if (section === "notice" && path.length === 2 && key) {
      if (actor.role !== "editor" && actor.role !== "lead") forbidden("Only editors and leads may view private copy");
      const notice = get(state.notices, id(key, "notice"), "notice");
      return { revision, notice, visibility: noticeVisibility(state, notice, at) };
    }
    if (section === "round" && path.length === 2 && key) {
      return { revision, ...roundView(state, id(key, "round"), actor) };
    }
    if (section === "handover" && path.length === 2 && key) {
      return { revision, ...handoverView(state, id(key, "handover"), actor, at) };
    }
    if (section === "statement" && path.length === 2 && key) {
      if (actor.role !== "lead" && actor.role !== "registrar") forbidden("Only leads and registrars may see lender statements");
      return { revision, ...lenderStatement(state, id(key, "lender")) };
    }
    if (section === "return-review" && path.length === 2 && key) {
      if (actor.role !== "lead" && actor.role !== "registrar") forbidden("Only leads and registrars may see return reviews");
      return { revision, review: get(state.returnReviews, id(key, "review"), "return review") };
    }
    if (section === "tally" && actor.role !== "lead") {
      forbidden("Only leads may read the day's tally");
    }
    if (section === "tally" && path.length === 1) {
      return { revision, tally: liveTally(state, at) };
    }
    if (section === "tally" && path.length === 2 && key) {
      return { revision, tally: get(state.tallies, id(key, "tally"), "tally") };
    }
    return missing("view", path.join("/"));
  });
}

