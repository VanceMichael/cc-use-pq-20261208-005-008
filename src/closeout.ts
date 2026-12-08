import { conflict, forbidden, requireVersion } from "./errors.js";
import { fields, id, select, text, version } from "./input.js";
import type { Actor, DeskState, LoanRecord } from "./model.js";
import { currentLeg, find, get, insert, openCases } from "./state.js";

export interface ReturnReview {
  id: string;
  loan: string;
  outcome: "returned" | "withdrawn";
  receipt: string;
  receiptTime: number;
  lender: string;
  label: string;
  history: { transfers: string[]; bookings: string[]; incidents: string[] };
  preparedBy: string;
  preparedAt: number;
  memo: string;
  status: "prepared" | "signed" | "rejected";
  version: number;
  decidedAt?: number;
  decidedBy?: string;
  decisionNote?: string;
}

function returnedEvidence(state: DeskState, loan: LoanRecord) {
  if (loan.status === "accepted") {
    conflict("loan_in_circulation", "Return review needs final custody evidence");
  }
  if (currentLeg(state, loan.id) || openCases(state, loan.id).length > 0) {
    conflict("unfinished_disposition", "Open transfer or case must be resolved before final review");
  }
  const custody = get(state.custody, loan.id, "custody");
  if (custody.location !== loan.lender) {
    conflict("custody_not_returned", "The loan is still assigned to a different location");
  }
  if (loan.status === "returned") {
    const leg = get(state.legs, custody.receipt, "transfer");
    if (leg.status !== "received" || leg.purpose !== "return" || leg.loan !== loan.id
        || leg.to !== loan.lender || leg.receivedAt !== custody.since) {
      conflict("receipt_not_matched", "The custody record does not match the lender's receipt");
    }
  } else if (custody.receipt !== "intake") {
    conflict("departure_exists", "A withdrawn loan requires evidence it never left the lender");
  }
  const bookings = Object.values(state.bookings).filter((item) => item.loan === loan.id);
  if (bookings.some((booking) => booking.status === "reserved" || booking.status === "installed")) {
    conflict("display_not_closed", "The installation or reservation was not released");
  }
  return {
    outcome: loan.status,
    receipt: custody.receipt,
    receiptTime: custody.since,
    lender: loan.lender,
    label: loan.inventoryLabel,
    history: {
      transfers: Object.values(state.legs).filter((item) => item.loan === loan.id).map((item) => item.id).sort(),
      bookings: bookings.map((item) => item.id).sort(),
      incidents: Object.values(state.cases).filter((item) => item.loan === loan.id).map((item) => item.id).sort(),
    },
  };
}

export function prepareReturnReview(state: DeskState, input: unknown, actor: Actor, at: number): ReturnReview {
  const body = fields(input, ["id", "loan", "memo"]);
  const loan = get(state.loans, id(body.loan, "loan"), "loan");
  const previous = Object.values(state.returnReviews).find(
    (review) => review.loan === loan.id && review.status !== "rejected",
  );
  if (previous) {
    conflict("review_exists", "This loan already has a live or signed review", { review: previous.id });
  }
  const outcome = returnedEvidence(state, loan);
  return insert(state.returnReviews, id(body.id, "id"), {
    id: id(body.id, "id"),
    loan: loan.id,
    ...outcome,
    preparedAt: at,
    preparedBy: actor.id,
    memo: text(body.memo, "memo", 600),
    status: "prepared",
    version: 1,
  }, "return review");
}

export function decideReturnReview(state: DeskState, input: unknown, actor: Actor, at: number): ReturnReview {
  const body = fields(input, ["id", "version", "decision", "note"]);
  const review = get(state.returnReviews, id(body.id, "id"), "return review");
  requireVersion(review.version, version(body.version), "review");
  if (review.status !== "prepared") conflict("review_decided", "A return review keeps its original decision");
  if (review.preparedBy === actor.id) forbidden("Review and signature must be performed by different operators");
  const decision = select(body.decision, "decision", ["signed", "rejected"] as const);
  if (decision === "signed") {
    const evidence = returnedEvidence(state, get(state.loans, review.loan, "loan"));
    if (evidence.receipt !== review.receipt || evidence.receiptTime !== review.receiptTime
        || evidence.outcome !== review.outcome || evidence.lender !== review.lender) {
      conflict("disposition_changed", "The loan evidence changed after the review was prepared");
    }
  }
  review.status = decision;
  review.decisionNote = text(body.note, "note", 600);
  review.decidedAt = at;
  review.decidedBy = actor.id;
  review.version += 1;
  return review;
}

export function lenderStatement(state: DeskState, lender: string) {
  const loans = Object.values(state.loans).filter((loan) => loan.lender === lender);
  const reviewByLoan = new Map(Object.values(state.returnReviews)
    .filter((review) => review.lender === lender && review.status === "signed")
    .map((review) => [review.loan, review]));
  const closed = [];
  const unreviewed = [];
  const outstanding = [];
  for (const loan of loans) {
    const signed = reviewByLoan.get(loan.id);
    if (signed) {
      closed.push({
        loan: loan.id,
        inventoryLabel: signed.label,
        outcome: signed.outcome,
        receipt: signed.receipt,
        signedAt: signed.decidedAt,
        review: signed.id,
      });
    } else if (loan.status === "accepted") {
      const custody = find(state.custody, loan.id);
      outstanding.push({
        loan: loan.id,
        inventoryLabel: loan.inventoryLabel,
        contractDue: loan.due,
        custody: custody?.location,
        unresolvedTransfer: currentLeg(state, loan.id)?.id,
      });
    } else {
      unreviewed.push({
        loan: loan.id,
        inventoryLabel: loan.inventoryLabel,
        status: loan.status,
      });
    }
  }
  return {
    lender,
    closed: closed.sort((a, b) => a.loan.localeCompare(b.loan)),
    outstanding: outstanding.sort((a, b) => a.contractDue - b.contractDue || a.loan.localeCompare(b.loan)),
    unreviewed: unreviewed.sort((a, b) => a.loan.localeCompare(b.loan)),
  };
}

