import { createHash, timingSafeEqual } from "node:crypto";
import { bad, DeskError } from "./errors.js";
import { fields, id, select } from "./input.js";
import { deskRoles, type Actor } from "./model.js";

interface Credential {
  actor: Actor;
  digest: Buffer;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export class ActorDirectory {
  private readonly entries: Credential[];

  constructor(input: unknown) {
    if (!Array.isArray(input) || input.length === 0 || input.length > 256) {
      bad("The desk needs between 1 and 256 staff credentials");
    }
    const names = new Set<string>();
    const keys = new Set<string>();
    this.entries = input.map((record) => {
      const body = fields(record, ["id", "role", "location", "token"]);
      const actorId = id(body.id, "id");
      const role = select(body.role, "role", deskRoles);
      const location = body.location === undefined ? undefined : id(body.location, "location");
      if ((role === "desk") !== Boolean(location)) bad("A location is required for each desk credential only");
      if (typeof body.token !== "string" || !/^[A-Za-z0-9_-]{24,128}$/.test(body.token)) {
        bad("Staff token must be a URL-safe string between 24 and 128 characters");
      }
      if (names.has(actorId) || keys.has(body.token)) bad("A staff identity or token is repeated");
      names.add(actorId);
      keys.add(body.token);
      return { actor: { id: actorId, role, location }, digest: digest(body.token) };
    });
  }

  identify(header: string | undefined): Actor {
    const match = /^Bearer ([A-Za-z0-9_-]{24,128})$/.exec(header ?? "");
    if (!match?.[1]) {
      throw new DeskError(401, "authentication_required", "A staff credential is required");
    }
    const presented = digest(match[1]);
    let actor: Actor | undefined;
    for (const entry of this.entries) {
      if (timingSafeEqual(entry.digest, presented)) actor = entry.actor;
    }
    if (!actor) throw new DeskError(401, "invalid_credential", "Staff credential was not recognized");
    return actor;
  }
}

