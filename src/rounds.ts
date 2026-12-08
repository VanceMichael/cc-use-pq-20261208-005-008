import { bad, conflict, forbidden, requireVersion } from "./errors.js";
import { fields, id, ids, instant, select, text, version } from "./input.js";
import { activeLoan } from "./loan.js";
import type { Actor, DeskState, Round } from "./model.js";
import { currentLeg, get, insert, openCases } from "./state.js";

export function startRound(state: DeskState, input: unknown, actor: Actor, at: number): Round {
  const body = fields(input, ["id", "loans", "due"]);
  const location = actor.location;
  if (!location) forbidden("This check is signed by the responsible desk");
  const due = instant(body.due, "due");
  if (due <= at || due - at > 12 * 3_600_000) {
    bad("A desk round must end within the current twelve-hour shift");
  }
  const loanIds = ids(body.loans, "loans");
  const items = loanIds.map((loanId) => {
    const loan = activeLoan(state, loanId);
    const custody = get(state.custody, loan.id, "custody");
    const leg = currentLeg(state, loan.id);
    if (custody.location !== location || (leg && leg.status !== "open")) {
      conflict("unavailable_for_count", `Loan ${loan.id} is not physically expected at this desk`);
    }
    const alreadyAssigned = Object.values(state.rounds).find((round) =>
      round.status === "open" && round.location === location && round.due > at
      && round.items.some((item) => item.loan === loan.id && !item.result));
    if (alreadyAssigned) {
      conflict("count_already_pending", "Loan already needs a check in another round", {
        loan: loan.id,
        round: alreadyAssigned.id,
      });
    }
    return {
      loan: loan.id,
      inventoryLabel: loan.inventoryLabel,
      receipt: custody.receipt,
      custodySince: custody.since,
    };
  });
  const roundId = id(body.id, "id");
  return insert(state.rounds, roundId, {
    id: roundId,
    startedBy: actor.id,
    location,
    openedAt: at,
    due,
    items,
    status: "open",
    version: 1,
  }, "round");
}

export function recordObservation(state: DeskState, input: unknown, actor: Actor, at: number): Round {
  const body = fields(input, ["id", "version", "loan", "result", "note"]);
  const round = get(state.rounds, id(body.id, "id"), "round");
  requireVersion(round.version, version(body.version), "round");
  if (round.location !== actor.location) forbidden("This round belongs to another desk");
  if (round.status !== "open" || at >= round.due) {
    conflict("round_inactive", "The desk can only fill an open, unexpired round");
  }
  const loanId = id(body.loan, "loan");
  const item = round.items.find((row) => row.loan === loanId);
  if (!item) conflict("loan_not_expected", "Loan was missing from the round's frozen count sheet");
  if (item.result) conflict("observation_exists", "A recorded observation cannot be replaced");
  const result = select(body.result, "result", ["seen", "missing", "moved"]);
  const custody = get(state.custody, loanId, "custody");
  const leg = currentLeg(state, loanId);
  const sameCustody = custody.location === round.location && custody.receipt === item.receipt
    && custody.since === item.custodySince && (!leg || leg.status === "open");
  const wasMoved = !sameCustody || state.loans[loanId]?.status !== "accepted";
  if ((result === "moved") !== wasMoved) {
    conflict("custody_changed", "Observation must distinguish missing inventory from changed custody");
  }
  const note = text(body.note, "note", 300);
  item.result = result;
  item.observedAt = at;
  item.observedBy = actor.id;
  item.note = note;
  if (result === "missing") {
    const existing = openCases(state, loanId).find((entry) => entry.kind === "inventory_missing");
    if (existing) {
      item.caseId = existing.id;
    } else {
      const caseId = `auto:count:${round.id}-count-${round.items.indexOf(item) + 1}`;
      insert(state.cases, caseId, {
        id: caseId,
        loan: loanId,
        openedBy: actor.id,
        kind: "inventory_missing",
        facts: note,
        openedAt: at,
        status: "open",
        version: 1,
      }, "case");
      item.caseId = caseId;
    }
  }
  round.version += 1;
  return round;
}

export function finishRound(state: DeskState, input: unknown, actor: Actor, at: number): Round {
  const body = fields(input, ["id", "version"]);
  const round = get(state.rounds, id(body.id, "id"), "round");
  requireVersion(round.version, version(body.version), "round");
  if (actor.location !== round.location && actor.role !== "lead") {
    forbidden("Only the responsible desk or the lead can sign off this round");
  }
  if (round.status !== "open") conflict("round_closed", "Round has already been filed");
  const outstanding = round.items.filter((item) => !item.result).map((item) => item.loan);
  if (outstanding.length > 0 && at < round.due) {
    conflict("count_incomplete", "The round is still open for these items", outstanding);
  }
  round.status = outstanding.length > 0 ? "incomplete" : "filed";
  round.finishedAt = at;
  round.finishedBy = actor.id;
  round.version += 1;
  return round;
}

export function roundView(state: DeskState, roundId: string, actor: Actor) {
  const round = get(state.rounds, roundId, "round");
  if (actor.role !== "lead" && actor.location !== round.location) {
    forbidden("Only the responsible desk and lead can see this count sheet");
  }
  return {
    round,
    outstanding: round.items.filter((item) => !item.result).map((item) => item.loan),
    findings: round.items.flatMap((item) => item.caseId
      ? [{ loan: item.loan, caseId: item.caseId, status: get(state.cases, item.caseId, "case").status }]
      : []),
  };
}

