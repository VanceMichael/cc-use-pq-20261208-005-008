import { bad, conflict, requireVersion } from "./errors.js";
import { fields, id, instant, integer, select, text, version, window } from "./input.js";
import { conditionBands, type Actor, type DeskState, type LoanRecord } from "./model.js";
import { currentLeg, find, get, insert, requireClear } from "./state.js";

export function enrollLoan(state: DeskState, input: unknown, actor: Actor, at: number): LoanRecord {
  const body = fields(input, [
    "id", "lender", "displayName", "inventoryLabel", "startsAt", "endsAt",
    "returnBy", "conditionBand", "footprint", "handlingNotes",
  ]);
  const loanId = id(body.id, "id");
  const lender = id(body.lender, "lender");
  if (!lender.startsWith("lender-")) {
    bad("Lender identifiers must start with lender-");
  }
  const displayWindow = window(body.startsAt, body.endsAt);
  const due = instant(body.returnBy, "returnBy");
  if (displayWindow.end > due || at >= displayWindow.end) {
    bad("Display must finish before the return deadline and after intake");
  }
  const inventoryLabel = text(body.inventoryLabel, "inventoryLabel", 80);
  const duplicate = Object.values(state.loans).find(
    (loan) => loan.lender === lender && loan.inventoryLabel === inventoryLabel && loan.status === "accepted",
  );
  if (duplicate) {
    conflict("inventory_in_use", "Inventory label already belongs to an active loan", { loan: duplicate.id });
  }
  const loan = insert<LoanRecord>(state.loans, loanId, {
    id: loanId,
    lender,
    displayName: text(body.displayName, "displayName", 100),
    inventoryLabel,
    displayWindow,
    due,
    band: select(body.conditionBand, "conditionBand", conditionBands),
    footprint: integer(body.footprint, "footprint", 1, 100),
    handlingNotes: text(body.handlingNotes, "handlingNotes", 400),
    status: "accepted",
    version: 1,
  }, "loan");
  insert(state.custody, loanId, {
    location: lender,
    desk: actor.id,
    since: at,
    receipt: "intake",
  }, "custody");
  return loan;
}

export function activeLoan(state: DeskState, loanId: string): LoanRecord {
  const loan = get(state.loans, loanId, "loan");
  if (loan.status !== "accepted") {
    conflict("inactive_loan", "Loan is no longer active", { status: loan.status });
  }
  return loan;
}

export function correctLoanLabel(state: DeskState, input: unknown): LoanRecord {
  const body = fields(input, ["id", "version", "displayName", "handlingNotes"]);
  const loan = activeLoan(state, id(body.id, "id"));
  requireVersion(loan.version, version(body.version), "loan");
  requireClear(state, loan.id);
  const displayName = text(body.displayName, "displayName", 100);
  const handlingNotes = text(body.handlingNotes, "handlingNotes", 400);
  if (loan.displayName === displayName && loan.handlingNotes === handlingNotes) {
    conflict("no_change", "The supplied details already match this loan");
  }
  loan.displayName = displayName;
  loan.handlingNotes = handlingNotes;
  loan.version += 1;
  return loan;
}

export function withdrawBeforeArrival(state: DeskState, input: unknown): LoanRecord {
  const body = fields(input, ["id", "version"]);
  const loan = activeLoan(state, id(body.id, "id"));
  requireVersion(loan.version, version(body.version), "loan");
  requireClear(state, loan.id);
  const custody = get(state.custody, loan.id, "custody");
  if (custody.location !== loan.lender || custody.receipt !== "intake" || currentLeg(state, loan.id)) {
    conflict("return_required", "A loan already in circulation must be returned by receipt");
  }
  for (const booking of Object.values(state.bookings)) {
    if (booking.loan === loan.id && booking.status === "reserved") {
      booking.status = "cancelled";
      booking.version += 1;
    }
  }
  loan.status = "withdrawn";
  loan.version += 1;
  return loan;
}

export function loanView(state: DeskState, loanId: string, at: number) {
  const loan = get(state.loans, loanId, "loan");
  const pending = currentLeg(state, loanId);
  const allBookings = Object.values(state.bookings).filter((booking) => booking.loan === loanId);
  const cases = Object.values(state.cases).filter((entry) => entry.loan === loanId);
  const notices = Object.values(state.notices).filter((notice) => notice.loan === loanId);
  return {
    loan,
    custody: find(state.custody, loanId),
    pending,
    bookings: allBookings.sort((a, b) => a.interval.start - b.interval.start || a.id.localeCompare(b.id)),
    cases: cases.sort((a, b) => a.openedAt - b.openedAt || a.id.localeCompare(b.id)),
    notices: notices.sort((a, b) => a.id.localeCompare(b.id)),
    overdue: loan.status === "accepted" && at > loan.due,
  };
}

