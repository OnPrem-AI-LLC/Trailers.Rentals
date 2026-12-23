// Why a rental is on the admin's "Waiting on you" list. Used by server/admin-queue.ts.

import type { Rental } from "./schema";
import { noticeEndsAt } from "./renewal";
import { awaitingPickup, isClosed, isLive, needsNewSignature, noticeAt, pickupUnrecorded, reserveState, trailerIsOut } from "./rental-rules";

export type RentalReason =
  | "payment_overdue" | "active_unpaid" | "return_reported" | "notice" | "agreement_not_sent" | "unsigned" | "unpaid" | "cancel_requested" | "reserved" | "reserve_ended" | "pickup" | "pickup_unrecorded" | "ending" | "no_billing" | "resign" | "not_returned" | "deposit" | "reserve_fee_refund";

export const ENDING_SOON_DAYS = 14;

/** The first date on which this active rental is due to end, if one is set. */
export function endOf(rental: Pick<Rental, "endDate" | "subscriptionEndsAt" | "noticeGivenAt">): Date | null {
  const dates = [rental.endDate, rental.subscriptionEndsAt ?? (rental.noticeGivenAt && noticeEndsAt(rental.noticeGivenAt))].filter((d): d is Date => !!d);
  return dates.length ? new Date(Math.min(...dates.map((d) => d.getTime()))) : null;
}

/** Why a rental needs somebody, with the date to show. One rental can be in several groups. */
export function rentalReasons(rental: Rental, now: Date): { reason: RentalReason; date: Date | null }[] {
  const found: { reason: RentalReason; date: Date | null }[] = [];
  // Also on a closed rental: the invoice is still owed until it is paid, or voided in Stripe.
  if (rental.paymentOverdueSince) found.push({ reason: "payment_overdue", date: rental.paymentOverdueSince });
  if (rental.returnReportedAt && !rental.returnConfirmedAt && (isLive(rental) || trailerIsOut(rental))) found.push({ reason: "return_reported", date: rental.returnReportedAt });
  if (isClosed(rental)) {
    if (trailerIsOut(rental)) found.push({ reason: "not_returned", date: rental.cancelledAt });
    if (rental.depositPaid && !rental.depositSettledAt) found.push({ reason: "deposit", date: rental.returnConfirmedAt ?? rental.cancelledAt });
    if (rental.reserveFeeRefundDueAt) found.push({ reason: "reserve_fee_refund", date: rental.reserveFeeRefundDueAt });
    return found;
  }
  // Both keep the trailer off the site for as long as the renter does nothing.
  if (rental.status === "pending_agreement") found.push(rental.agreementSentAt ? { reason: "unsigned", date: rental.agreementSentAt } : { reason: "agreement_not_sent", date: rental.createdAt });
  if (rental.cancelRequestedAt) found.push({ reason: "cancel_requested", date: rental.cancelRequestedAt });
  // A hold that ran out cancels the rental by itself. One that stays here waits for Stripe, or for changed terms to be signed.
  const hold = reserveState(rental, now);
  if (hold === "held") found.push({ reason: "reserved", date: rental.reservedUntil });
  else if (hold === "ended") found.push({ reason: "reserve_ended", date: rental.reservedUntil });
  else if (rental.status === "pending_payment" && !rental.depositPaid) found.push({ reason: "unpaid", date: rental.agreementSignedAt });
  if (!isLive(rental)) return found;
  if (!rental.depositPaid) found.push({ reason: "active_unpaid", date: rental.agreementSignedAt ?? rental.createdAt });

  if (needsNewSignature(rental)) found.push({ reason: "resign", date: rental.agreementResignRequestedAt });
  // An admin who scheduled the end already knows.
  if (noticeAt(rental) && !rental.cancelWhenBillingEnds) found.push({ reason: "notice", date: noticeAt(rental) });
  const end = endOf(rental);
  // Also when the date has passed and the rental is still open.
  if (end && end.getTime() <= now.getTime() + ENDING_SOON_DAYS * 24 * 60 * 60 * 1000) found.push({ reason: "ending", date: end });
  if (pickupUnrecorded(rental)) found.push({ reason: "pickup_unrecorded", date: rental.startDate });
  // Monthly billing starts at pickup, so until then it is not missing. An unconfirmed pickup keeps it from starting.
  if (awaitingPickup(rental)) found.push({ reason: "pickup", date: rental.firstPaymentAt ?? rental.agreementSignedAt });
  else if (rental.startDate && !rental.stripeSubscriptionId && !rental.subscriptionEndsAt) found.push({ reason: "no_billing", date: rental.startDate });
  return found;
}
