/**
 * The billing side of ending a rental, shared by the admin actions and the
 * QR return so both stop the subscription and flag the same refund.
 */

import type { Rental } from "@shared/schema";
import { formatCents } from "@shared/pricing";
import { refundDue, returnedCents } from "@shared/refund-rules";
import { isClosed, neverPickedUp, pickupUnrecorded } from "@shared/rental-rules";
import { cancelSubscriptionNow, expireOpenCheckoutSessions, findLiveSubscriptionForRental } from "./subscription-service";
import { getUncachableStripeClient } from "./stripeClient";
import { storage } from "./storage";
import { raiseActionRequired } from "./action-required";

export interface Actor {
  userId?: string | null;
  isAdminEntry?: boolean;
  ipAddress?: string | null;
}

/**
 * End everything that can still bill this rental: its subscription, one Stripe
 * has but the rental does not record yet, and any setup page left open. Throws
 * when Stripe refuses, and then the renter may still be billed.
 */
export async function stopBilling(rental: Rental, how: string, actor: Actor): Promise<{ stopped: boolean }> {
  let stopped = false;
  if (rental.stripeSubscriptionId) {
    await cancelSubscriptionNow(rental, { how, ...actor });
    stopped = true;
  }
  if (rental.stripeCustomerId) {
    const stripe = await getUncachableStripeClient();
    await expireOpenCheckoutSessions(stripe, rental.stripeCustomerId, rental.id);
    const unrecorded = await findLiveSubscriptionForRental(stripe, rental.stripeCustomerId, rental.id);
    if (unrecorded) {
      await stripe.subscriptions.cancel(unrecorded.id);
      await storage.createAuditLog({
        userId: actor.userId ?? null,
        actionType: "subscription_cancelled",
        entityType: "rental",
        entityId: rental.id,
        description: `Stripe subscription ${unrecorded.id}, which the rental did not record, was cancelled (${how})`,
        isAdminEntry: !!actor.isAdminEntry,
        ipAddress: actor.ipAddress ?? null,
      });
      stopped = true;
    }
  }
  return { stopped };
}

/** For a close that has already happened (the trailer is back): a Stripe failure is flagged, not thrown. Returns false then. */
export async function stopBillingOnClose(rental: Rental, how: string, actor: Actor): Promise<boolean> {
  try {
    await stopBilling(rental, how, actor);
    return true;
  } catch (err) {
    console.error(`[closeout] could not stop billing for rental ${rental.id}:`, err);
    await raiseActionRequired({
      rentalId: rental.id,
      actionType: "subscription_cancel_failed",
      title: "monthly billing did not stop",
      message: `The rental was closed (${how}) but Stripe could not confirm that its monthly billing${rental.stripeSubscriptionId ? ` (subscription ${rental.stripeSubscriptionId})` : ""} has stopped, so the renter may still be billed. Check it from the rental page or the Stripe dashboard.`,
      dedupeKey: rental.stripeSubscriptionId ?? "unrecorded",
      userId: actor.userId,
      ipAddress: actor.ipAddress,
    });
    return false;
  }
}

/** Before pickup the whole first payment goes back, after it only the security deposit; and only what was actually collected. */
export function depositRefundMessage(rental: Rental): string {
  const payment = rental.stripeDepositIntentId
    ? ` Stripe payment: ${rental.stripeDepositIntentId}.`
    : " No Stripe payment is on file for it; see the audit log for how it was paid.";
  if (neverPickedUp(rental)) {
    const due = refundDue(rental);
    return `The trailer was never picked up, so refund the whole first payment${due != null ? ` of ${formatCents(due)}` : ""}.${rental.reserveFeeAmount ? ` That leaves out the reserve fee of ${formatCents(rental.reserveFeeAmount)}, which is not refundable.` : ""}${payment}`;
  }
  const unsure = pickupUnrecorded(rental) ? " No pickup was ever recorded for this rental: if the trailer never left the yard, refund the whole first payment instead." : "";
  if (rental.depositAmount == null) {
    return `Refund the security deposit. The refundable amount was not recorded for this rental; check the signed agreement.${unsure}${payment}`;
  }
  return `Refund the security deposit of ${formatCents(rental.depositAmount)} after inspection. The first month's rent and any Service Plan charge are not refundable.${unsure}${payment}`;
}

/** What Stripe has sent back of the recorded first payment. */
async function firstPaymentReturned(rental: Rental): Promise<number> {
  if (!rental.stripeDepositIntentId) return 0;
  return returnedCents((await storage.listRentalAdjustments(rental.id)).filter((a) => a.paymentIntentId === rental.stripeDepositIntentId));
}

/** Everything due back on a closed rental has gone back, so nothing is left to settle. */
export async function settleIfReturned(rental: Rental): Promise<boolean> {
  if (!isClosed(rental) || !rental.depositPaid || rental.depositSettledAt) return false;
  const due = refundDue(rental);
  const back = await firstPaymentReturned(rental);
  if (due == null || back < due) return false;
  if (!(await storage.updateRentalIfCurrent(rental, { depositSettledAt: new Date() }))) return false;
  await storage.createAuditLog({
    userId: null, actionType: "deposit_settled", entityType: "rental", entityId: rental.id,
    description: `${neverPickedUp(rental) ? "First payment" : "Security deposit"} settled: ${formatCents(back)} has gone back in Stripe, all of the ${formatCents(due)} due`,
    metadata: JSON.stringify({ due, returned: back }), isAdminEntry: false, ipAddress: null,
  });
  return true;
}

export async function flagDepositRefund(rental: Rental, actor: Actor): Promise<void> {
  if (!rental.depositPaid || await settleIfReturned(rental)) return;
  const back = await firstPaymentReturned(rental);
  await raiseActionRequired({
    rentalId: rental.id,
    actionType: "deposit_refund_needed",
    title: neverPickedUp(rental) ? "first payment refund due" : "deposit refund due",
    message: `${depositRefundMessage(rental)}${back > 0 ? ` ${formatCents(back)} of the first payment has already gone back.` : ""}`,
    dedupeKey: "deposit_refund",
    metadata: { depositAmount: rental.depositAmount, firstPaymentAmount: rental.firstPaymentAmount, paymentIntentId: rental.stripeDepositIntentId },
    userId: actor.userId,
    ipAddress: actor.ipAddress,
  });
}
