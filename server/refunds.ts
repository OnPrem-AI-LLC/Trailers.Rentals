/**
 * Refunds and disputes in Stripe, written to the rental they belong to. The site
 * makes one refund itself: everything paid, when an admin cancels before the
 * pickup (refundCancelled). All others an admin makes in the Stripe dashboard,
 * and this is how the site learns of them. Each record function reads the charge or dispute from
 * Stripe as it is now, so a late or repeated event changes nothing.
 */

import type Stripe from "stripe";
import { and, eq, isNotNull } from "drizzle-orm";
import { rentals, trailers, type Rental, type RentalAdjustment } from "@shared/schema";
import { formatCents } from "@shared/pricing";
import { REFUND_PART_LABELS, disputeIsOver, disputeNeedsAnswer, firstPaymentPart, leftToRefund, returnedCents, unpaidByRefund, type RefundPart, type RefundResult } from "@shared/refund-rules";
import { isClosed, neverPickedUp } from "@shared/rental-rules";
import { raiseActionRequired } from "./action-required";
import { findIntent } from "./first-payment";
import { db } from "./db";
import { flagDepositRefund, settleIfReturned, stopBilling, type Actor } from "./rental-closeout";
import { storage } from "./storage";
import { idOf, invoiceSubscriptionId } from "./stripe-invoice";
import { getUncachableStripeClient } from "./stripeClient";

/** The rental a charge paid for. Null for a charge that has nothing to do with one. */
async function rentalForCharge(charge: Stripe.Charge): Promise<Rental | null> {
  const intentId = idOf(charge.payment_intent);
  const first = intentId ? await storage.getRentalByFirstPayment(intentId) : undefined;
  if (first) return first;
  const named = charge.metadata?.rentalId ? await storage.getRental(charge.metadata.rentalId) : undefined;
  if (named) return named;
  // Monthly charges carry no metadata. The site makes one Stripe customer per rental.
  const customerId = idOf(charge.customer);
  const own = customerId ? await storage.listRentalsByStripeCustomer(customerId) : [];
  return own.length === 1 ? own[0] : null;
}

const isFirstPayment = (rental: Rental, charge: Stripe.Charge) => !!rental.stripeDepositIntentId && rental.stripeDepositIntentId === idOf(charge.payment_intent);

/** For a charge that is not the first payment. */
async function partOf(stripe: Stripe, charge: Stripe.Charge): Promise<RefundPart> {
  const intentId = idOf(charge.payment_intent);
  if (!intentId || charge.metadata?.type === "deposit") return "other"; // a second first payment, sent back
  if (charge.metadata?.type === "reserve") return "reserve_fee";
  try {
    const { data } = await stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: intentId }, limit: 1, expand: ["data.invoice"] });
    const inv = data[0]?.invoice;
    return inv && typeof inv !== "string" && !inv.deleted && invoiceSubscriptionId(inv) ? "monthly" : "other";
  } catch (err) {
    console.warn(`[refunds] could not find the invoice of ${intentId}:`, err instanceof Error ? err.message : err);
    return "other";
  }
}

/** Nothing on the site to attach it to. Kept in the audit log; Stripe tells the account owner itself. */
async function logUnmatched(kind: string, id: string, charge: Stripe.Charge, amount: number): Promise<void> {
  console.warn(`[refunds] ${kind} ${id} on charge ${charge.id} matches no rental`);
  const seen = await storage.hasAuditLog({ entityType: "stripe", entityId: id });
  if (seen) return;
  await storage.createAuditLog({
    userId: null, actionType: "unmatched_stripe_event", entityType: "stripe", entityId: id,
    description: `Stripe ${kind} ${id} of ${formatCents(amount)} on charge ${charge.id} matches no rental. Nothing was changed`,
    metadata: JSON.stringify({ chargeId: charge.id }), isAdminEntry: false, ipAddress: null,
  });
}

// ── Refunds ─────────────────────────────────────────────────────────────────

export async function recordRefunds(stripe: Stripe, chargeId: string): Promise<void> {
  const charge = await stripe.charges.retrieve(chargeId);
  const refunds = (await stripe.refunds.list({ charge: charge.id, limit: 100 })).data.sort((a, b) => a.created - b.created);
  const rental = await rentalForCharge(charge);
  if (!rental) {
    for (const r of refunds) await logUnmatched("refund", r.id, charge, r.amount);
    return;
  }

  const first = isFirstPayment(rental, charge);
  const otherPart = first || !refunds.length ? null : await partOf(stripe, charge);
  const rows: RentalAdjustment[] = [];
  for (const refund of refunds) {
    rows.push(await storage.saveRentalAdjustment({
      rentalId: rental.id,
      kind: "refund",
      stripeId: refund.id,
      chargeId: charge.id,
      paymentIntentId: idOf(charge.payment_intent),
      amount: refund.amount,
      part: otherPart ?? firstPaymentPart(rental, returnedCents(rows), refund.amount),
      status: refund.status ?? "pending",
      reason: refund.failure_reason ?? refund.reason ?? null,
      createdAt: new Date(refund.created * 1000),
    }));
  }

  const back = returnedCents(rows);
  const unpaid = first && unpaidByRefund(rental, charge, back);
  for (const row of rows) await announceRefund(rental, charge, row);
  if (rental.reserveFeeRefundDueAt && rental.reserveIntentId === idOf(charge.payment_intent) && back >= charge.amount) await storage.updateRental(rental.id, { reserveFeeRefundDueAt: null });
  if (unpaid) await setUnpaid(rental, charge, back);
  else if (rental.reserveIntentId === idOf(charge.payment_intent) && back >= charge.amount) await setUnreserved(rental);
  else if (first) {
    if (!neverPickedUp(rental) && rental.depositAmount != null && back > rental.depositAmount) {
      await raiseActionRequired({
        rentalId: rental.id,
        actionType: "refund_exceeds_deposit",
        title: "more than the deposit was refunded",
        message: `${formatCents(back)} of the first payment has been refunded in Stripe. The refundable security deposit is ${formatCents(rental.depositAmount)}. Check that this was meant.`,
        dedupeKey: `${charge.id}_${back}`,
      });
    }
    await settleIfReturned(rental);
  }
}

/** One audit entry and one email per refund, and another if its outcome changes to failed. */
async function announceRefund(rental: Rental, charge: Stripe.Charge, row: RentalAdjustment): Promise<void> {
  const failed = row.status === "failed" || row.status === "canceled";
  const what = `${formatCents(row.amount)} of a ${formatCents(charge.amount)} payment (${(REFUND_PART_LABELS[row.part] ?? row.part).toLowerCase()})`;
  const news = await raiseActionRequired({
    rentalId: rental.id,
    actionType: failed ? "stripe_refund_failed" : "stripe_refund_recorded",
    title: failed ? "a refund did not go through" : `${formatCents(row.amount)} refunded in Stripe`,
    message: failed
      ? `The refund of ${what} ${row.status === "failed" ? "failed" : "was cancelled"}${row.reason ? ` (${row.reason.replace(/_/g, " ")})` : ""}, so the renter does not have the money. Refund ${row.stripeId}, charge ${charge.id}. Send it another way.`
      : `Refund of ${what} made in Stripe. Refund ${row.stripeId}, charge ${charge.id}.`,
    dedupeKey: row.stripeId,
    forInformation: !failed,
    metadata: { refundId: row.stripeId, chargeId: charge.id, amount: row.amount, part: row.part, status: row.status },
  });
  // It was settled by this refund, and the money is owed again.
  if (!failed || !news || !isClosed(rental)) return;
  if (rental.depositSettledAt && isFirstPayment(rental, charge)) await storage.updateRental(rental.id, { depositSettledAt: null });
  if (rental.reserveIntentId === idOf(charge.payment_intent)) await storage.updateRental(rental.id, { reserveFeeRefundDueAt: new Date() });
}

/**
 * The whole first payment went back before the pickup, so the rental waits for
 * its first payment again instead of looking paid. The renter is not emailed:
 * whether the rental is cancelled or paid again is for the admin to say.
 */
async function setUnpaid(rental: Rental, charge: Stripe.Charge, back: number): Promise<void> {
  // First: if Stripe refuses, nothing has changed and the event comes again.
  const { stopped } = await stopBilling(rental, "first payment refunded in full", {});
  const reverted = await db.transaction(async (tx) => {
    const [row] = await tx.update(rentals).set({
      status: "pending_payment", depositPaid: false, depositAmount: null, firstPaymentAmount: null, firstPaymentAt: null,
      startDate: null, renewalConsentAt: null, renewalTermsVersion: null,
      // A reserve fee stays counted, but its hold is long over and must not cancel the rental now.
      reservedUntil: null,
    }).where(and(eq(rentals.id, rental.id), eq(rentals.status, rental.status), eq(rentals.depositPaid, true), eq(rentals.stripeDepositIntentId, rental.stripeDepositIntentId!))).returning();
    // The open rental still holds it, so it is not listed.
    if (row) await tx.update(trailers).set({ status: "available" }).where(and(eq(trailers.id, rental.trailerId), eq(trailers.status, "rented")));
    return row;
  });
  // Picked up, cancelled or changed in this second: the retry looks at it again.
  if (!reverted) throw new Error(`Rental ${rental.id} changed while its refund was being recorded`);
  await raiseActionRequired({
    rentalId: rental.id,
    actionType: "first_payment_refunded",
    title: "first payment refunded in full",
    message: `The whole first payment of ${formatCents(back)} was refunded in Stripe before the pickup. The rental is back to waiting for its first payment${stopped ? " and monthly billing was stopped" : ""}. If it is not going ahead, cancel it: until then it holds the trailer.`,
    dedupeKey: charge.id,
    metadata: {
      before: { status: rental.status, depositPaid: true, depositAmount: rental.depositAmount, firstPaymentAmount: rental.firstPaymentAmount },
      after: { status: "pending_payment", depositPaid: false },
      chargeId: charge.id,
    },
  });
}

/** The reserve fee went back before the first payment, so nothing comes off that any more. Later it changes nothing. */
async function setUnreserved(rental: Rental): Promise<void> {
  const [row] = await db.update(rentals).set({ reserveFeeAmount: null, reservedUntil: null })
    .where(and(eq(rentals.id, rental.id), eq(rentals.depositPaid, false), eq(rentals.status, rental.status), isNotNull(rentals.reserveFeeAmount))).returning();
  if (!row || isClosed(rental)) return;
  await storage.createAuditLog({
    userId: null, actionType: "reservation_ended", entityType: "rental", entityId: rental.id,
    description: "The reserve fee was refunded in full. The trailer is no longer reserved by it and the whole first payment is due again",
    metadata: JSON.stringify({ before: { reserveFeeAmount: rental.reserveFeeAmount, reservedUntil: rental.reservedUntil } }), isAdminEntry: false, ipAddress: null,
  });
}

// ── Cancelled before pickup: everything goes back ───────────────────────────

/** All that is left of one card payment. Throws when Stripe refuses. Null: there is no such payment. */
async function refundRest(rental: Rental, intentId: string | null, part: RefundPart, rows: RentalAdjustment[]): Promise<number | null> {
  const stripe = await getUncachableStripeClient();
  const intent = await findIntent(stripe, intentId);
  const charge = intent?.latest_charge;
  if (!intent || intent.status !== "succeeded" || !charge || typeof charge === "string") return null;
  const left = leftToRefund(intent.amount_received, charge.amount_refunded, rows);
  if (left <= 0) return 0;
  // Two clicks are one refund. A try after a failed one is a new request: Stripe would only repeat its first answer.
  const failures = (await storage.getAuditLogs("rental", rental.id)).filter((l) => l.actionType === "cancel_refund_failed" || l.actionType === "stripe_refund_failed").length;
  const refund = await stripe.refunds.create(
    { payment_intent: intent.id, amount: left, reason: "requested_by_customer", metadata: { rentalId: rental.id, type: "cancelled_before_pickup" } },
    { idempotencyKey: `cancel_refund_${intent.id}_${left}_${failures}` },
  );
  if (refund.status === "failed" || refund.status === "canceled") throw new Error(`Stripe refund ${refund.id} ${refund.status}`);
  // The refund's own event writes the same row again, and tells the admin.
  await storage.saveRentalAdjustment({
    rentalId: rental.id, kind: "refund", stripeId: refund.id, chargeId: charge.id, paymentIntentId: intent.id,
    amount: refund.amount, part, status: refund.status ?? "pending", reason: refund.reason ?? null, createdAt: new Date(refund.created * 1000),
  });
  return left;
}

/**
 * Refund a rental that was just cancelled before its pickup: the first payment,
 * and the reserve fee only when the admin chose to give it back (we are the ones
 * cancelling), which the rental remembers until it is done. Called again by the
 * admin after a failure; what already went back is not sent twice.
 */
export async function refundCancelled(rental: Rental, actor: Actor): Promise<{ firstPayment: RefundResult | null; reserveFee: RefundResult | null }> {
  if (rental.status !== "cancelled" || !neverPickedUp(rental)) return { firstPayment: null, reserveFee: null };
  const send = async (intentId: string | null, part: RefundPart, owed: number | null): Promise<RefundResult> => {
    const what = REFUND_PART_LABELS[part].toLowerCase();
    // Refunds made earlier and disputes lost: that money is not owed again.
    const rows = intentId ? (await storage.listRentalAdjustments(rental.id)).filter((a) => a.paymentIntentId === intentId) : [];
    const already = returnedCents(rows);
    const rest = owed == null ? null : Math.max(0, owed - already);
    try {
      const amount = await refundRest(rental, intentId, part, rows);
      if (amount == null) return { state: "by_hand", amount: rest, already };
      await storage.createAuditLog({
        userId: actor.userId ?? null, actionType: "rental_refunded", entityType: "rental", entityId: rental.id,
        description: amount > 0
          ? `Cancelled before pickup: ${formatCents(amount)} (${what}) refunded in Stripe, payment ${intentId}`
          : `Cancelled before pickup: the ${what} had already gone back in full, payment ${intentId}`,
        metadata: JSON.stringify({ paymentIntentId: intentId, amount, part }), isAdminEntry: !!actor.isAdminEntry, ipAddress: actor.ipAddress ?? null,
      });
      return amount > 0 ? { state: "sent", amount, already } : { state: "returned", amount: owed };
    } catch (err) {
      console.error(`[refunds] ${rental.id}: could not refund ${intentId}:`, err);
      await raiseActionRequired({
        rentalId: rental.id, actionType: "cancel_refund_failed", title: "a refund did not go through",
        message: `The rental was cancelled before pickup, but Stripe did not refund the ${what}${rest != null ? ` of ${formatCents(rest)}` : ""} (payment ${intentId}). Try again from the rental page, or refund it in the Stripe dashboard.`,
        dedupeKey: `${intentId}_${Date.now()}`, metadata: { paymentIntentId: intentId, part }, userId: actor.userId, ipAddress: actor.ipAddress,
      });
      return { state: "by_hand", amount: rest, already };
    }
  };

  let firstPayment: RefundResult | null = null;
  if (rental.depositPaid && !rental.depositSettledAt) {
    const { reserveFeeAmount, firstPaymentAmount } = rental;
    firstPayment = await send(rental.stripeDepositIntentId, "first_payment", firstPaymentAmount == null ? null : firstPaymentAmount - (reserveFeeAmount ?? 0));
    if (firstPayment.state !== "by_hand") await storage.updateRentalIfCurrent(rental, { depositSettledAt: new Date() });
    else await flagDepositRefund(rental, actor);
    // Only on a rental from before billing waited for the pickup.
    if (await storage.hasAuditLog({ entityType: "rental", entityId: rental.id, actionTypes: ["recurring_payment_received"] })) {
      await raiseActionRequired({
        rentalId: rental.id, actionType: "monthly_refund_needed", title: "monthly payments to refund",
        message: "The renter also made monthly payments for this rental and never picked up the trailer. Refund those in the Stripe dashboard.",
        dedupeKey: "before_pickup", userId: actor.userId, ipAddress: actor.ipAddress,
      });
    }
  }
  const reserveFee = rental.reserveFeeRefundDueAt ? await send(rental.reserveIntentId, "reserve_fee", rental.reserveFeeAmount) : null;
  if (reserveFee && reserveFee.state !== "by_hand") await storage.updateRental(rental.id, { reserveFeeRefundDueAt: null });
  return { firstPayment, reserveFee };
}

// ── Disputes ────────────────────────────────────────────────────────────────

/**
 * A dispute leaves the rental as it is: until it is lost the money may come
 * back, and once it is, only a person can say what happens to the rental.
 */
export async function recordDispute(stripe: Stripe, disputeId: string): Promise<void> {
  const dispute = await stripe.disputes.retrieve(disputeId, { expand: ["charge"] });
  const charge = typeof dispute.charge === "string" ? await stripe.charges.retrieve(dispute.charge) : dispute.charge;
  const rental = await rentalForCharge(charge);
  if (!rental) return logUnmatched("dispute", dispute.id, charge, dispute.amount);

  const first = isFirstPayment(rental, charge);
  const part = first ? "first_payment" : await partOf(stripe, charge);
  await storage.saveRentalAdjustment({
    rentalId: rental.id,
    kind: "dispute",
    stripeId: dispute.id,
    chargeId: charge.id,
    paymentIntentId: idOf(charge.payment_intent),
    amount: dispute.amount,
    part,
    status: dispute.status,
    reason: dispute.reason,
    createdAt: new Date(dispute.created * 1000),
  });

  const what = `${formatCents(dispute.amount)} (${REFUND_PART_LABELS[part].toLowerCase()}, reason: ${dispute.reason.replace(/_/g, " ")})`;
  const metadata = { disputeId: dispute.id, chargeId: charge.id, amount: dispute.amount, part, status: dispute.status };
  const due = dispute.evidence_details?.due_by;
  await raiseActionRequired({
    rentalId: rental.id,
    actionType: "stripe_dispute_opened",
    title: "the renter's bank disputes a payment",
    message: `A payment of ${what} is disputed. ${disputeNeedsAnswer(dispute.status) ? `Answer it in the Stripe dashboard${due ? ` before ${new Date(due * 1000).toISOString().slice(0, 10)}` : ""}; without an answer it is lost.` : `Its status in Stripe is ${dispute.status.replace(/_/g, " ")}.`} Dispute ${dispute.id}, charge ${charge.id}.`,
    dedupeKey: dispute.id,
    metadata,
  });
  if (!disputeIsOver(dispute.status)) return;

  const lost = dispute.status === "lost";
  await raiseActionRequired({
    rentalId: rental.id,
    actionType: "stripe_dispute_closed",
    title: lost ? "a disputed payment was lost" : "a disputed payment was closed in your favor",
    message: lost
      ? `The dispute over ${what} was lost and the money went back to the renter.${first && !isClosed(rental) ? " The rental still shows its first payment as paid. Arrange another payment with the renter, or cancel the rental." : ""} Dispute ${dispute.id}.`
      : `The dispute over ${what} is closed (${dispute.status.replace(/_/g, " ")}) and you keep the payment. Dispute ${dispute.id}.`,
    dedupeKey: `${dispute.id}_${dispute.status}`,
    forInformation: !lost,
    metadata,
  });
  if (lost && first) await settleIfReturned(rental);
}
