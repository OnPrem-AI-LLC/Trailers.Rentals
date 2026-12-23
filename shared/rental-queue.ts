// Why a rental is on the admin's "Waiting on you" list. Used by server/admin-queue.ts.

import type { Rental } from "./schema";
import { isClosed, isLive, needsNewSignature, trailerIsOut } from "./rental-rules";

export type RentalReason =
  | "agreement_not_sent" | "unpaid" | "ending" | "no_billing" | "resign" | "not_returned" | "deposit";

export const ENDING_SOON_DAYS = 14;

/** The first date on which this active rental is due to end, if one is set. */
export function endOf(rental: Pick<Rental, "endDate" | "subscriptionEndsAt">): Date | null {
  const dates = [rental.endDate, rental.subscriptionEndsAt].filter((d): d is Date => !!d);
  return dates.length ? new Date(Math.min(...dates.map((d) => d.getTime()))) : null;
}

/** Why a rental needs somebody, with the date to show. One rental can be in several groups. */
export function rentalReasons(rental: Rental, now: Date): { reason: RentalReason; date: Date | null }[] {
  const found: { reason: RentalReason; date: Date | null }[] = [];
  if (isClosed(rental)) {
    if (trailerIsOut(rental)) found.push({ reason: "not_returned", date: rental.cancelledAt });
    if (rental.depositPaid && !rental.depositSettledAt) found.push({ reason: "deposit", date: rental.returnConfirmedAt ?? rental.cancelledAt });
    return found;
  }
  if (rental.status === "pending_agreement" && !rental.agreementSentAt) found.push({ reason: "agreement_not_sent", date: rental.createdAt });
  if (rental.status === "pending_payment" && !rental.depositPaid) found.push({ reason: "unpaid", date: rental.agreementSignedAt });
  if (!isLive(rental)) return found;

  if (needsNewSignature(rental)) found.push({ reason: "resign", date: rental.agreementResignRequestedAt });
  const end = endOf(rental);
  // Also when the date has passed and the rental is still open.
  if (end && end.getTime() <= now.getTime() + ENDING_SOON_DAYS * 24 * 60 * 60 * 1000) found.push({ reason: "ending", date: end });
  if (!rental.stripeSubscriptionId && !rental.subscriptionEndsAt) found.push({ reason: "no_billing", date: rental.startDate });
  return found;
}
