/**
 * An invoice Stripe could not collect. The rental carries the flag (dashboard,
 * admin pages, "Waiting on you" list), the renter gets a link to pay or change
 * the card, and the admin is told, once per try. Paying clears it by itself.
 *
 * Every function asks Stripe for the invoice as it is now: events arrive late
 * and out of order, and a paid invoice must never be flagged again.
 */

import type Stripe from "stripe";
import { and, eq, isNull, or } from "drizzle-orm";
import { rentals, type Rental } from "@shared/schema";
import { formatCents } from "@shared/pricing";
import { db } from "./db";
import { sendPaymentFailedEmail, sendPaymentOverdueAdminEmail, trailerFields } from "./email-service";
import { storage } from "./storage";
import { attemptKey, invoiceState, invoiceSubscriptionId } from "./stripe-invoice";

/** The renter's sign-in address when the rental has one, else the company's. */
export async function renterOf(rental: Rental) {
  const [user, company] = await Promise.all([rental.userId ? storage.getUser(rental.userId) : undefined, storage.getCompany(rental.companyId)]);
  const email = user?.username ?? company?.email;
  if (!email) return null;
  const name = user ? [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username : company?.ownerName ?? company?.name ?? email;
  return { renterEmail: email, renterName: name, companyName: company?.name ?? name };
}

/**
 * Flag the rental if the invoice is owed, and tell both sides about this try.
 * The flag names one invoice, the first that failed; when it is paid the next
 * one takes its place (clearOverdue). Safe to repeat.
 */
export async function reportUnpaidInvoice(stripe: Stripe, rental: Rental, invoiceId: string, eventId?: string): Promise<void> {
  const inv = await stripe.invoices.retrieve(invoiceId);
  if (invoiceState(inv, new Date()) !== "owed") return;
  await flag(rental, inv);

  const key = attemptKey(inv);
  if (await storage.hasAuditLog({ entityType: "rental", entityId: rental.id, actionTypes: ["recurring_payment_failed"], metadata: { key: "attemptKey", value: key } })) return;

  const subId = invoiceSubscriptionId(inv);
  if (subId) {
    // The card used on the invoice page also pays the next months.
    await stripe.subscriptions.update(subId, { payment_settings: { save_default_payment_method: "on_subscription" } })
      .catch((err) => console.warn(`[overdue] could not set ${subId} to keep the new card:`, err instanceof Error ? err.message : err));
  }
  await sendEmails(rental, inv, !!subId);
  const retryAt = inv.next_payment_attempt ? new Date(inv.next_payment_attempt * 1000) : null;
  // Last: it marks this try as reported.
  await storage.createAuditLog({
    userId: null, actionType: "recurring_payment_failed", entityType: "rental", entityId: rental.id,
    description: `${subId ? "Monthly payment" : "Invoice"} of ${formatCents(inv.amount_remaining)} was not paid: invoice ${inv.id}, attempt ${inv.attempt_count}. The renter was sent a link to pay it. ${retryAt ? `Stripe tries the card again ${retryAt.toISOString()}` : "Stripe will not try the card again by itself"}.`,
    metadata: JSON.stringify({ ...(eventId ? { stripeEventId: eventId } : {}), attemptKey: key, invoiceId: inv.id, amount: inv.amount_remaining, attempt: inv.attempt_count, retryAt }),
    isAdminEntry: false, ipAddress: null,
  });
}

async function flag(rental: Rental, inv: Stripe.Invoice): Promise<void> {
  await db.update(rentals)
    .set({ paymentOverdueSince: rental.overdueInvoiceId === inv.id && rental.paymentOverdueSince ? rental.paymentOverdueSince : new Date(), overdueInvoiceId: inv.id, overdueAmount: inv.amount_remaining })
    .where(and(eq(rentals.id, rental.id), or(isNull(rentals.overdueInvoiceId), eq(rentals.overdueInvoiceId, inv.id))));
}

/** Email failures are in the admin email log; the flag and the queue carry the message without them. */
async function sendEmails(rental: Rental, inv: Stripe.Invoice, monthly: boolean): Promise<void> {
  try {
    const [renter, trailer] = await Promise.all([renterOf(rental), storage.getTrailer(rental.trailerId)]);
    const data = {
      rentalId: rental.id,
      ...trailerFields(trailer),
      amount: inv.amount_remaining,
      monthly,
      payUrl: inv.hosted_invoice_url ?? null,
      retryAt: inv.next_payment_attempt ? new Date(inv.next_payment_attempt * 1000) : null,
    };
    const results = await Promise.allSettled([
      renter ? sendPaymentFailedEmail({ ...data, ...renter }) : Promise.reject(new Error("no address for the renter")),
      sendPaymentOverdueAdminEmail({ ...data, companyName: renter?.companyName ?? rental.companyId, attempt: inv.attempt_count }),
    ]);
    for (const r of results) if (r.status === "rejected") console.error(`[overdue] email for rental ${rental.id} failed:`, r.reason);
  } catch (err) {
    console.error(`[overdue] emails for rental ${rental.id} failed:`, err);
  }
}

/**
 * Clear the flag once its invoice is paid, voided or written off. Another
 * unpaid invoice of the same rental is flagged in its place. Returns whether
 * the flag was cleared.
 */
export async function clearIfSettled(stripe: Stripe, rental: Rental): Promise<boolean> {
  const invoiceId = rental.overdueInvoiceId;
  if (!invoiceId) return false;
  let status: string;
  try {
    const inv = await stripe.invoices.retrieve(invoiceId);
    if (invoiceState(inv, new Date()) !== "settled") return false;
    status = inv.status!;
  } catch (err) {
    if ((err as { code?: string }).code !== "resource_missing") throw err;
    status = "deleted";
  }
  const [cleared] = await db.update(rentals).set({ paymentOverdueSince: null, overdueInvoiceId: null, overdueAmount: null })
    .where(and(eq(rentals.id, rental.id), eq(rentals.overdueInvoiceId, invoiceId))).returning();
  if (!cleared) return false;
  const how = { paid: "was paid", void: "was voided in Stripe", uncollectible: "was marked uncollectible in Stripe" }[status] ?? "no longer exists in Stripe";
  await storage.createAuditLog({
    userId: null, actionType: "payment_overdue_cleared", entityType: "rental", entityId: rental.id,
    description: `Overdue invoice ${invoiceId}${rental.overdueAmount != null ? ` of ${formatCents(rental.overdueAmount)}` : ""} ${how}. The rental is no longer marked as overdue for it`,
    metadata: JSON.stringify({ invoiceId, status, overdueSince: rental.paymentOverdueSince }), isAdminEntry: false, ipAddress: null,
  });
  if (rental.stripeCustomerId) {
    const open = await stripe.invoices.list({ customer: rental.stripeCustomerId, status: "open", limit: 100 });
    // One Stripe customer is made per rental, so its invoices are this rental's.
    const next = open.data.filter((i) => i.id && invoiceState(i, new Date()) === "owed").sort((a, b) => a.created - b.created)[0];
    if (next) await flag(cleared, next);
  }
  return true;
}
