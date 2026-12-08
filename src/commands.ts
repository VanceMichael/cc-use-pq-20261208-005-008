import { cancelLeg, dispatchLeg, issueLeg, receiveLeg } from "./custody.js";
import { forbidden, missing } from "./errors.js";
import { decideHold, openHold } from "./hold.js";
import { correctLoanLabel, enrollLoan, withdrawBeforeArrival } from "./loan.js";
import type { Actor, DeskRole, DeskState } from "./model.js";
import { draftNotice, publishNotice, retireNotice, reviseNotice } from "./notice.js";
import { cancelBooking, closeRoom, registerRoom, releaseClosure, reserveSpace } from "./space.js";
import { confirmBackAtOrigin, sendBackToOrigin } from "./returns.js";
import { finishRound, recordObservation, startRound } from "./rounds.js";
import { offerHandover, answerHandover, cancelHandover, refreshHandover } from "./handover.js";
import { prepareReturnReview, decideReturnReview } from "./closeout.js";
import { fileTally } from "./tally.js";

type Handler = (state: DeskState, body: unknown, actor: Actor, at: number) => unknown;
type Command = { roles: readonly DeskRole[]; execute: Handler };

const commands = new Map<string, Command>([
  ["enroll-loan", { roles: ["registrar"], execute: enrollLoan }],
  ["correct-label", {
    roles: ["registrar"],
    execute: (state, body) => correctLoanLabel(state, body),
  }],
  ["withdraw-loan", {
    roles: ["registrar"],
    execute: (state, body) => withdrawBeforeArrival(state, body),
  }],
  ["register-room", {
    roles: ["planner"],
    execute: (state, body) => registerRoom(state, body),
  }],
  ["close-room", {
    roles: ["planner", "lead"],
    execute: (state, body, _actor, at) => closeRoom(state, body, at),
  }],
  ["release-room", {
    roles: ["planner", "lead"],
    execute: (state, body, _actor, at) => releaseClosure(state, body, at),
  }],
  ["reserve-space", {
    roles: ["planner"],
    execute: (state, body, _actor, at) => reserveSpace(state, body, at),
  }],
  ["cancel-booking", {
    roles: ["planner"],
    execute: (state, body) => cancelBooking(state, body),
  }],
  ["issue-transfer", {
    roles: ["registrar"],
    execute: (state, body, _actor, at) => issueLeg(state, body, at),
  }],
  ["dispatch-transfer", { roles: ["desk"], execute: dispatchLeg }],
  ["receive-transfer", { roles: ["desk"], execute: receiveLeg }],
  ["cancel-transfer", {
    roles: ["registrar"],
    execute: (state, body) => cancelLeg(state, body),
  }],
  ["open-case", { roles: ["desk", "registrar", "lead"], execute: openHold }],
  ["decide-case", { roles: ["registrar", "lead"], execute: decideHold }],
  ["draft-notice", { roles: ["editor"], execute: draftNotice }],
  ["revise-notice", { roles: ["editor"], execute: reviseNotice }],
  ["publish-notice", { roles: ["editor", "lead"], execute: publishNotice }],
  ["retire-notice", { roles: ["editor", "lead"], execute: retireNotice }],
  ["refuse-transfer", { roles: ["desk"], execute: sendBackToOrigin }],
  ["receive-back", { roles: ["desk"], execute: confirmBackAtOrigin }],
  ["start-round", { roles: ["desk"], execute: startRound }],
  ["record-observation", { roles: ["desk"], execute: recordObservation }],
  ["finish-round", { roles: ["desk", "lead"], execute: finishRound }],
  ["offer-handover", { roles: ["desk"], execute: offerHandover }],
  ["refresh-handover", { roles: ["desk"], execute: refreshHandover }],
  ["answer-handover", { roles: ["desk"], execute: answerHandover }],
  ["cancel-handover", { roles: ["desk", "lead"], execute: cancelHandover }],
  ["prepare-return-review", { roles: ["registrar"], execute: prepareReturnReview }],
  ["decide-return-review", { roles: ["lead"], execute: decideReturnReview }],
  ["file-tally", { roles: ["lead"], execute: fileTally }],
]);

export function commandFor(operation: string, actor: Actor): Handler {
  const command = commands.get(operation);
  if (!command) missing("operation", operation);
  if (!command.roles.includes(actor.role)) {
    forbidden(`This role cannot perform ${operation}`);
  }
  return command.execute;
}

export function validOperation(operation: string): boolean {
  return commands.has(operation);
}

