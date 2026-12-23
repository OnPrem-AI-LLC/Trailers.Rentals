// What a Stripe refund or dispute means for a rental. The server records them
// with these rules and the admin pages show them.

import type { Rental, RentalAdjustment } from "./schema";
import { formatCents } from "./pricing";
import { isLive, neverPickedUp, trailerIsOut, type PickupRecord } from "./rental-rules";

export type RefundPart = "deposit" | "first_payment" | "monthly" | "reserve_fee" | "other";

export const REFUND_PART_LABELS: Record<string, string> = {
  deposit: "Security deposit",
  first_payment: "First payment",
  monthly: "Monthly payment",
  reserve_fee: "Reserve fee",
  other: "Other payment",
};

type PickupState = PickupRecord & Pick<Rental, "returnConfirmedAt">;

/**
 * Which part of the first payment a refund returns. Stripe knows one payment,
 * not its lines. Only the deposit is refundable once the trailer was picked up
 * and the rental is over, so a refund within it is the deposit; any other is
 * recorded as the first payment as a whole.
 */
export function firstPaymentPart(r: PickupState & Pick<Rental, "depositAmount">, refundedBefore: number, amount: number): RefundPart {
  if (isLive(r) || neverPickedUp(r) || r.depositAmount == null) return "first_payment";
  return refundedBefore + amount <= r.depositAmount ? "deposit" : "first_payment";
}

/** The first payment went back in full and the trailer never left: the rental is unpaid again. */
export function unpaidByRefund(r: PickupState, charge: { amount: number }, refunded: number): boolean {
  return r.depositPaid && isLive(r) && neverPickedUp(r) && !trailerIsOut(r) && refunded >= charge.amount;
}

/** What has to go back when a paid rental closes: all of it before pickup (less a reserve fee, which is kept), the deposit after. Null when it was not recorded. */
export function refundDue(r: PickupState & Pick<Rental, "depositAmount" | "firstPaymentAmount" | "reserveFeeAmount">): number | null {
  if (!neverPickedUp(r)) return r.depositAmount;
  return r.firstPaymentAmount == null ? null : r.firstPaymentAmount - (r.reserveFeeAmount ?? 0);
}

const NOT_RETURNED = ["failed", "canceled"];

/** Money that left, or is leaving, through this row. An open dispute can still be won. */
export function returnedCents(rows: Pick<RentalAdjustment, "kind" | "status" | "amount">[]): number {
  return rows.reduce((n, a) => n + ((a.kind === "refund" ? !NOT_RETURNED.includes(a.status) : a.status === "lost") ? a.amount : 0), 0);
}

/**
 * What is still to be sent back of one card payment. Stripe counts its own
 * refunds, but not a lost dispute, which returned money through the bank.
 */
export function leftToRefund(received: number, refundedInStripe: number, rows: Pick<RentalAdjustment, "kind" | "status" | "amount">[]): number {
  return Math.max(0, received - refundedInStripe - returnedCents(rows.filter((a) => a.kind === "dispute")));
}

/**
 * "sent": it went back in Stripe now. "returned": all of it had gone back before,
 * by a refund or a lost dispute. "by_hand": there is no card payment to refund, or
 * Stripe refused; an admin was told.
 */
export interface RefundResult {
  state: "sent" | "returned" | "by_hand";
  /** Cents of this refund, or still to be refunded. Null when nobody recorded what was paid. */
  amount: number | null;
  /** Cents that had gone back before it. */
  already?: number;
}

/** For the renter's email. `what` is what is due back, e.g. "everything you paid". */
export function refundSentence(r: RefundResult, what: string): string {
  const amount = r.amount != null ? `, ${formatCents(r.amount)}` : "";
  if (r.state === "returned") return `${what[0].toUpperCase()}${what.slice(1)}${amount}, has already gone back to you, so there is nothing more to refund.`;
  const before = r.already ? ` ${formatCents(r.already)} of ${what} had already gone back to you.` : "";
  const now = r.already ? "the rest" : what;
  return r.state === "sent"
    ? `We refunded ${now}${amount}, to the card you paid with. It can take several days to show on your statement.${before}`
    : `We will refund ${now}${amount}.${before}`;
}

/** Stripe waits for the yard's answer until a deadline; without one the dispute is lost. */
export function disputeNeedsAnswer(status: string): boolean {
  return status === "needs_response" || status === "warning_needs_response";
}

export const disputeIsOver = (status: string) => ["won", "lost", "warning_closed", "prevented"].includes(status);

/** For a badge: Stripe's word in plain English. */
export function adjustmentStatus(a: Pick<RentalAdjustment, "kind" | "status">): string {
  if (a.kind === "refund") return a.status === "succeeded" ? "refunded" : a.status.replace(/_/g, " ");
  if (disputeNeedsAnswer(a.status)) return "answer needed";
  return a.status === "warning_closed" ? "closed" : a.status.replace(/_/g, " ").replace("warning ", "");
}
