/**
 * The billing side of ending a rental, shared by the admin status change and
 * the QR return so both stop the subscription and flag the same refund.
 */

import type { Rental } from "@shared/schema";
import { formatCents } from "@shared/pricing";
import { cancelSubscriptionNow } from "./subscription-service";
import { raiseActionRequired } from "./action-required";

interface Actor {
  userId?: string | null;
  isAdminEntry?: boolean;
  ipAddress?: string | null;
}

/** Returns false when Stripe refused, in which case the renter is still being billed. */
export async function stopBillingOnClose(rental: Rental, how: string, actor: Actor): Promise<boolean> {
  if (!rental.stripeSubscriptionId) return true;
  try {
    await cancelSubscriptionNow(rental, { how, ...actor });
    return true;
  } catch (err) {
    console.error(`[closeout] could not cancel subscription ${rental.stripeSubscriptionId}:`, err);
    await raiseActionRequired({
      rentalId: rental.id,
      actionType: "subscription_cancel_failed",
      title: "monthly billing did not stop",
      message: `The rental was closed (${how}) but Stripe subscription ${rental.stripeSubscriptionId} could not be cancelled, so the renter is still being billed. Cancel it from the rental page or the Stripe dashboard.`,
      dedupeKey: rental.stripeSubscriptionId,
      userId: actor.userId,
      ipAddress: actor.ipAddress,
    });
    return false;
  }
}

/** Only the security deposit is refundable, and only what was actually collected. */
export function depositRefundMessage(rental: Rental): string {
  const payment = rental.stripeDepositIntentId
    ? ` Stripe payment: ${rental.stripeDepositIntentId}.`
    : " No Stripe payment is on file for it; see the audit log for how it was paid.";
  if (rental.depositAmount == null) {
    return `Refund the security deposit. The refundable amount was not recorded for this rental; check the signed agreement.${payment}`;
  }
  return `Refund the security deposit of ${formatCents(rental.depositAmount)} after inspection. The first month's rent and any Service Plan charge are not refundable.${payment}`;
}

export async function flagDepositRefund(rental: Rental, actor: Actor): Promise<void> {
  if (!rental.depositPaid) return;
  await raiseActionRequired({
    rentalId: rental.id,
    actionType: "deposit_refund_needed",
    title: "deposit refund due",
    message: depositRefundMessage(rental),
    dedupeKey: "deposit_refund",
    metadata: { depositAmount: rental.depositAmount, firstPaymentAmount: rental.firstPaymentAmount, paymentIntentId: rental.stripeDepositIntentId },
    userId: actor.userId,
    ipAddress: actor.ipAddress,
  });
}
