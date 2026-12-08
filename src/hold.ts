import { conflict, forbidden, requireVersion } from "./errors.js";
import { fields, id, select, text, version } from "./input.js";
import { activeLoan } from "./loan.js";
import type { Actor, DeskState, HoldCase, Leg } from "./model.js";
import { get, insert } from "./state.js";

const operatorKinds = ["condition_report", "hold_instructions"] as const;

export function openHold(state: DeskState, input: unknown, actor: Actor, at: number): HoldCase {
  const body = fields(input, ["id", "loan", "kind", "facts"]);
  const loan = activeLoan(state, id(body.loan, "loan"));
  const custody = get(state.custody, loan.id, "custody");
  if (actor.role === "desk" && actor.location !== custody.location) {
    forbidden("Only the responsible location can open a desk condition case");
  }
  return insert(state.cases, id(body.id, "id"), {
    id: id(body.id, "id"),
    loan: loan.id,
    kind: select(body.kind, "kind", operatorKinds),
    facts: text(body.facts, "facts", 500),
    openedBy: actor.id,
    openedAt: at,
    status: "open",
    version: 1,
  }, "case");
}

export function reportSealMismatch(
  state: DeskState, leg: Leg, observed: string, actor: Actor, at: number, presentedAt = leg.to,
): HoldCase {
  const existing = Object.values(state.cases).find(
    (entry) => entry.leg === leg.id && entry.kind === "seal_mismatch" && entry.status !== "cleared",
  );
  if (existing) return existing;
  const sequence = Object.values(state.cases).filter((entry) => entry.leg === leg.id).length + 1;
  const caseId = `auto:seal:${leg.id}-seal-${sequence}`;
  return insert(state.cases, caseId, {
    id: caseId,
    loan: leg.loan,
    leg: leg.id,
    kind: "seal_mismatch",
    facts: `Seal presented at ${presentedAt}: ${observed}`,
    openedBy: actor.id,
    openedAt: at,
    status: "open",
    version: 1,
  }, "case");
}

export function decideHold(state: DeskState, input: unknown, actor: Actor, at: number): HoldCase {
  const body = fields(input, ["id", "version", "decision", "resolution"]);
  const entry = get(state.cases, text(body.id, "id", 75), "case");
  requireVersion(entry.version, version(body.version), "case");
  if (entry.status === "cleared") conflict("case_closed", "This case was already cleared");
  if (entry.openedBy === actor.id) forbidden("A second operator must decide a case");
  const next = select(body.decision, "decision", ["cleared", "referred"]);
  if (next === entry.status) conflict("already_referred", "Case is already with the designated lead");
  if (entry.status === "referred" && actor.role !== "lead") {
    forbidden("The designated lead decides referred cases");
  }
  entry.status = next;
  entry.resolution = text(body.resolution, "resolution", 500);
  entry.resolvedBy = actor.id;
  entry.resolvedAt = at;
  entry.version += 1;
  return entry;
}

