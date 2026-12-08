import type { DeskHandover } from "./handover.js";
import type { ReturnReview } from "./closeout.js";
import type { Window } from "./input.js";

export const conditionBands = ["standard", "buffered", "enclosed"] as const;
export const deskRoles = ["planner", "registrar", "desk", "editor", "lead"] as const;

export type ConditionBand = typeof conditionBands[number];
export type DeskRole = typeof deskRoles[number];

export interface Actor {
  id: string;
  role: DeskRole;
  location?: string;
}

export interface LoanRecord {
  id: string;
  lender: string;
  displayName: string;
  inventoryLabel: string;
  displayWindow: Window;
  due: number;
  band: ConditionBand;
  footprint: number;
  handlingNotes: string;
  status: "accepted" | "withdrawn" | "returned";
  version: number;
}

export interface ExhibitRoom {
  id: string;
  name: string;
  publicName: string;
  open: Window;
  bands: ConditionBand[];
  capacity: number;
  version: number;
}

export interface Closure {
  id: string;
  room: string;
  interval: Window;
  reason: string;
  releasedAt?: number;
}

export interface Booking {
  id: string;
  loan: string;
  room: string;
  interval: Window;
  units: number;
  status: "reserved" | "installed" | "ended" | "cancelled";
  endedAt?: number;
  version: number;
}

export interface Custodian {
  location: string;
  desk: string;
  since: number;
  receipt: string;
}

export interface Leg {
  id: string;
  loan: string;
  from: string;
  to: string;
  purpose: "arrival" | "installation" | "removal" | "return";
  status: "open" | "departed" | "received" | "returning" | "returned_to_origin" | "cancelled";
  openedAt: number;
  due: number;
  booking?: string;
  carrier: string;
  expectedSeal: string;
  departedAt?: number;
  receivedAt?: number;
  receivedSeal?: string;
  cancellationReason?: string;
  refusedAt?: number;
  refusedBy?: string;
  returnedAt?: number;
  version: number;
}

export type CaseKind = "seal_mismatch" | "condition_report" | "hold_instructions" | "inventory_missing";

export interface HoldCase {
  id: string;
  loan: string;
  openedBy: string;
  kind: CaseKind;
  facts: string;
  openedAt: number;
  status: "open" | "cleared" | "referred";
  leg?: string;
  resolution?: string;
  resolvedBy?: string;
  resolvedAt?: number;
  version: number;
}

export interface Notice {
  id: string;
  loan: string;
  booking: string;
  label: string;
  accessNote: string;
  approvedBy?: string;
  approvedAt?: number;
  draftedBy: string;
  status: "draft" | "published" | "retired";
  revision: number;
  retiredReason?: string;
}

export interface ShiftTally {
  id: string;
  day: string;
  filedAt: number;
  filedBy: string;
  loans: number;
  returned: string[];
  casesAwaitingAction: string[];
  installed: string[];
  transfersAwaitingReceipt: string[];
  circulating: Array<{
    loan: string;
    at: string;
    transfer?: string;
  }>;
}

export interface RoundItem {
  loan: string;
  inventoryLabel: string;
  receipt: string;
  custodySince: number;
  observedAt?: number;
  observedBy?: string;
  result?: "seen" | "moved" | "missing";
  note?: string;
  caseId?: string;
}

export interface Round {
  id: string;
  startedBy: string;
  location: string;
  openedAt: number;
  due: number;
  finishedAt?: number;
  finishedBy?: string;
  status: "open" | "filed" | "incomplete";
  version: number;
  items: RoundItem[];
}

export interface DeskState {
  rounds: Record<string, Round>;
  handovers: Record<string, DeskHandover>;
  returnReviews: Record<string, ReturnReview>;
  loans: Record<string, LoanRecord>;
  rooms: Record<string, ExhibitRoom>;
  closures: Record<string, Closure>;
  bookings: Record<string, Booking>;
  custody: Record<string, Custodian>;
  legs: Record<string, Leg>;
  cases: Record<string, HoldCase>;
  notices: Record<string, Notice>;
  tallies: Record<string, ShiftTally>;
}

export function emptyDesk(): DeskState {
  return {
    rounds: {},
    handovers: {},
    returnReviews: {},
    loans: {},
    rooms: {},
    closures: {},
    bookings: {},
    custody: {},
    legs: {},
    cases: {},
    notices: {},
    tallies: {},
  };
}

