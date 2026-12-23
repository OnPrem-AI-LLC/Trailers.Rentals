/**
 * The reserve fee: a renter who has signed holds the trailer for a short time
 * and pays the rest of the first payment within it. The open rental already
 * keeps the trailer off the site; this records the fee and until when it holds.
 * What happens when the time is up is in rental-service.ts (lapseIfDue).
 */

import { and, eq, inArray, isNull } from "drizzle-orm";
import { rentals, type Rental } from "@shared/schema";
import { firstPaymentDueCents, formatCents, reservedUntilFrom } from "@shared/pricing";
import { raiseActionRequired } from "./action-required";
import { db } from "./db";
import { sendReservedEmails, trailerFields } from "./email-service";
import { closeIntent, closeOpenFirstPayments, findIntent, isRefunded, isReserveFeeFor } from "./first-payment";
import { storage } from "./storage";
import { getUncachableStripeClient } from "./stripeClient";

/** Not yet active. "pending_agreement": an admin changed the terms while the renter was paying. */
const OPEN = ["pending_agreement", "pending_payment"];

/**
 * Record a reserve fee Stripe has received. Called by the webhook and by the
 * renter's return from paying; safe to repeat. Returns the rental when the fee
 * counts for it. Money that cannot be used is flagged for a refund.
 */
export async function recordReserveFee(rentalId: string, intentId: string, by: { userId?: string; ipAddress?: string | null } = {}): Promise<Rental | null> {
  const stripe = await getUncachableStripeClient();
  const intent = await findIntent(stripe, intentId);
  if (!intent || intent.status !== "succeeded" || !isReserveFeeFor(intent, rentalId) || isRefunded(intent)) return null;

  const charge = intent.latest_charge;
  let paidAt = charge && typeof charge !== "string" ? new Date(charge.created * 1000) : new Date();
  // Stripe could not tell us for longer than the hold lasts: it starts now, or it would be over unused.
  if (reservedUntilFrom(paidAt) <= new Date()) paidAt = new Date();
  const [reserved] = await db.update(rentals).set({
    reserveFeeAmount: intent.amount_received, reservePaidAt: paidAt, reservedUntil: reservedUntilFrom(paidAt), reserveIntentId: intent.id,
  }).where(and(eq(rentals.id, rentalId), inArray(rentals.status, OPEN), eq(rentals.depositPaid, false), isNull(rentals.reservePaidAt))).returning();
  if (!reserved) {
    const rental = await storage.getRental(rentalId);
    if (rental?.reserveIntentId === intent.id && rental.reserveFeeAmount != null) return rental;
    await raiseActionRequired({
      rentalId,
      actionType: "unexpected_payment_received",
      title: "reserve fee needs a refund",
      message: `A reserve fee of ${formatCents(intent.amount_received)} was received for a rental that ${!rental ? "no longer exists" : rental.depositPaid ? "is already paid" : rental.reservePaidAt ? "was already reserved" : `is ${rental.status.replace(/_/g, " ")}`}. The rental was not changed. Refund Stripe payment ${intent.id}, or contact the renter.`,
      dedupeKey: intent.id,
      metadata: { paymentIntentId: intent.id },
      ...by,
    });
    return null;
  }

  await storage.createAuditLog({
    userId: by.userId ?? null, actionType: "trailer_reserved", entityType: "rental", entityId: rentalId,
    description: `Reserve fee of ${formatCents(intent.amount_received)} received (Stripe payment ${intent.id}). The trailer is reserved until ${reserved.reservedUntil!.toISOString()}; ${formatCents(firstPaymentDueCents(reserved))} of the first payment is left to pay`,
    metadata: JSON.stringify({ paymentIntentId: intent.id, amount: intent.amount_received, reservedUntil: reserved.reservedUntil }),
    isAdminEntry: false, ipAddress: by.ipAddress ?? null,
  });
  // A page left open for the whole amount would not count the fee.
  await closeOpenFirstPayments(stripe, reserved).catch((err) => console.error(`[reserve] ${rentalId}: could not close the open first payment:`, err));
  try {
    const [company, trailer] = await Promise.all([storage.getCompany(reserved.companyId), storage.getTrailer(reserved.trailerId)]);
    if (company) {
      await sendReservedEmails({
        rentalId, companyName: company.name, renterEmail: company.email, renterName: company.ownerName, ...trailerFields(trailer),
        monthlyRate: reserved.monthlyRate, servicePlanMonthly: reserved.servicePlanMonthly, reserveFeeAmount: reserved.reserveFeeAmount, reservedUntil: reserved.reservedUntil!,
      });
    }
  } catch (err) {
    console.error(`[reserve] emails for ${rentalId} failed:`, err);
  }
  return reserved;
}

/**
 * Before the renter pays in full, or the rental closes: leave no reserve page
 * open. A fee that turns out to be paid already is recorded.
 */
export async function closeReservePage(rental: Rental): Promise<void> {
  if (!rental.reserveIntentId || rental.reserveFeeAmount != null) return;
  const settled = await closeIntent(await getUncachableStripeClient(), rental.reserveIntentId);
  if (settled?.status === "succeeded") await recordReserveFee(rental.id, settled.id);
}
