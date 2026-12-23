/**
 * What happens once a rental's first payment (first month's rent, one-month
 * deposit, first month of the Service Plan) is in.
 *
 * The SINGLE path for it: the Stripe webhook, the renter's return from
 * paying, and an admin's confirmation all call finalizeDepositPayment. Every
 * step is safe to repeat. Callers that pass a paymentIntentId have already
 * checked with Stripe that it succeeded and belongs to this rental.
 *
 *  1. Check the rental can take the payment (awaiting payment, or already
 *     active with the first payment outstanding). Money that arrives for any
 *     other rental activates nothing and is flagged for refund.
 *  2. Record the payment and activate the rental; mark the trailer rented
 *  3. Create the monthly subscription, if the renter agreed to renewal
 *  4. Email renter and admin (once), then write the audit log
 */

import { storage } from './storage';
import { db } from './db';
import { rentals, trailers, type Rental } from '@shared/schema';
import { and, eq } from 'drizzle-orm';
import { getUncachableStripeClient } from './stripeClient';
import { randomBytes } from 'crypto';
import { createMonthlySubscription } from './subscription-service';
import { raiseActionRequired } from './action-required';
import { formatCents } from '@shared/pricing';
import { subscriptionTrialEnd } from '@shared/renewal';

export interface FinalizeDepositOptions {
  rentalId: string;
  paymentIntentId?: string;
  stripeCustomerId?: string;   // if provided, will be persisted if not already set
  paymentMethodId?: string;    // the card that paid; becomes the customer's default for monthly billing
  depositAmount: number | null;      // cents, the refundable part; null when not known
  firstPaymentAmount: number | null; // cents, everything collected
  /** Set when an admin records a check, wire or cash payment instead of a Stripe one. */
  offline?: { method: string; reference?: string; reason: string };
  triggeredBy: 'webhook' | 'client_callback' | 'admin_manual';
  userId?: string; // for audit log; nullable for webhook path
  ipAddress?: string | null;
}

export type FinalizeOutcome =
  | 'activated'         // the rental was awaiting payment and is now active
  | 'recorded'          // the rental was already active; its first payment is now on file
  | 'already_paid'      // this payment was recorded earlier
  | 'duplicate_payment' // the rental was already paid some other way; needs a refund
  | 'not_payable'       // the rental is cancelled, completed or unsigned; needs a refund
  | 'rental_not_found';

export interface FinalizeResult {
  outcome: FinalizeOutcome;
  /** The rental's status afterwards; null when there is no such rental. */
  status: string | null;
  subscriptionCreated: boolean;
  subscriptionBlockedNoConsent: boolean;
  needsSubscriptionRetry: boolean;
}

const LIVE_STATUSES = ['active', 'active_in_use'];
const FINALIZED_ACTIONS = ['deposit_finalized_webhook', 'deposit_finalized_client_callback', 'deposit_finalized_admin_manual'];

/** Take a payment nothing can be done with: tell the admin, change nothing. */
async function rejectPayment(opts: FinalizeDepositOptions, outcome: FinalizeOutcome, status: string | null, why: string): Promise<FinalizeResult> {
  if (opts.paymentIntentId) {
    const amount = opts.firstPaymentAmount != null ? ` of ${formatCents(opts.firstPaymentAmount)}` : '';
    await raiseActionRequired({
      rentalId: opts.rentalId,
      actionType: 'unexpected_payment_received',
      title: 'payment needs a refund',
      message: `A payment${amount} was received ${why}. The rental was not changed. Refund Stripe payment ${opts.paymentIntentId}, or contact the renter.`,
      dedupeKey: opts.paymentIntentId,
      metadata: { paymentIntentId: opts.paymentIntentId, outcome },
      userId: opts.userId,
      ipAddress: opts.ipAddress,
    });
  }
  return { outcome, status, subscriptionCreated: false, subscriptionBlockedNoConsent: false, needsSubscriptionRetry: false };
}

/**
 * Record the payment on the row. Compare-and-set on the status that was read:
 * the webhook and the renter's return usually arrive within the same second,
 * and an admin may be cancelling at that moment. Exactly one caller wins.
 */
async function recordPayment(rental: Rental, opts: FinalizeDepositOptions): Promise<boolean> {
  const activating = rental.status === 'pending_payment';
  const now = new Date();
  return db.transaction(async (tx) => {
    const won = await tx.update(rentals).set({
      depositPaid: true,
      depositAmount: opts.depositAmount,
      firstPaymentAmount: opts.firstPaymentAmount,
      // The intent that paid, so a later one is recognised as a second payment.
      stripeDepositIntentId: opts.paymentIntentId ?? null,
      // A rental an admin activated earlier keeps its status and start date.
      ...(activating ? { status: 'active' } : {}),
      ...(activating || !rental.startDate ? { startDate: now } : {}),
      ...(opts.stripeCustomerId && !rental.stripeCustomerId ? { stripeCustomerId: opts.stripeCustomerId } : {}),
      ...(!rental.pickupToken ? { pickupToken: randomBytes(32).toString('hex') } : {}),
      ...(!rental.returnToken ? { returnToken: randomBytes(32).toString('hex') } : {}),
      // A check or wire says nothing about the renewal consent ticked on an
      // abandoned card page. Billing then starts from the renter's dashboard,
      // which collects consent and a card together.
      ...(opts.offline ? { renewalConsentAt: null, renewalTermsVersion: null } : {}),
    }).where(and(eq(rentals.id, rental.id), eq(rentals.depositPaid, false), eq(rentals.status, rental.status))).returning({ id: rentals.id });
    if (won.length === 0) return false;
    await tx.update(trailers).set({ status: 'rented' }).where(eq(trailers.id, rental.trailerId));
    return true;
  });
}

export async function finalizeDepositPayment(opts: FinalizeDepositOptions): Promise<FinalizeResult> {
  const { rentalId, paymentIntentId, triggeredBy, userId, ipAddress } = opts;

  // ── 1 & 2. Check the rental, record the payment ───────────────────────────
  let rental = await storage.getRental(rentalId);
  let recorded: 'activated' | 'recorded' | null = null;
  // A second pass only when another writer changed the row in between.
  for (let attempt = 0; rental && !rental.depositPaid && !recorded; attempt++) {
    if (rental.status !== 'pending_payment' && !LIVE_STATUSES.includes(rental.status)) {
      return rejectPayment(opts, 'not_payable', rental.status, `for a rental that is ${rental.status.replace(/_/g, ' ')}`);
    }
    if (attempt >= 3) throw new Error(`Rental ${rentalId} kept changing while its payment was being recorded`);
    if (await recordPayment(rental, opts)) recorded = rental.status === 'pending_payment' ? 'activated' : 'recorded';
    rental = await storage.getRental(rentalId);
  }
  if (!rental) return rejectPayment(opts, 'rental_not_found', null, 'for a rental that no longer exists');
  if (!recorded && paymentIntentId && rental.stripeDepositIntentId !== paymentIntentId) {
    return rejectPayment(opts, 'duplicate_payment', rental.status, 'for a rental whose first payment was already recorded');
  }

  // The caller that records the payment also announces it. If that run died
  // before its audit entry (the last step), a later delivery finishes the job;
  // the two minutes keep a concurrent caller from announcing it as well.
  let announce = recorded !== null;
  if (!announce && rental.startDate && Date.now() - rental.startDate.getTime() > 2 * 60 * 1000) {
    announce = !(await storage.hasAuditLog({ entityType: 'rental', entityId: rentalId, actionTypes: FINALIZED_ACTIONS }));
  }

  // ── 3. Monthly subscription ───────────────────────────────────────────────
  let customerId = rental.stripeCustomerId;
  if (!customerId && opts.stripeCustomerId) {
    customerId = opts.stripeCustomerId;
    await storage.updateRental(rentalId, { stripeCustomerId: customerId });
  }

  if (opts.paymentMethodId && customerId) {
    try {
      const stripe = await getUncachableStripeClient();
      await stripe.customers.update(customerId, { invoice_settings: { default_payment_method: opts.paymentMethodId } });
    } catch (pmErr) {
      console.warn('[deposit] Could not set default payment method:', pmErr);
    }
  }

  let subscriptionCreated = false;
  const wantsSubscription = !rental.stripeSubscriptionId && rental.monthlyRate > 0 && LIVE_STATUSES.includes(rental.status);
  // No consent to automatic renewal on file: never enrol silently. The rental
  // stays active and the renter starts billing from the dashboard. A rental
  // whose subscription has ended is in the same state on purpose.
  const subscriptionBlockedNoConsent = wantsSubscription && !rental.renewalConsentAt;
  if (subscriptionBlockedNoConsent && announce) await reportNoConsent(rental, opts);

  if (wantsSubscription && !subscriptionBlockedNoConsent && customerId) {
    try {
      const subscriptionId = await createMonthlySubscription(await getUncachableStripeClient(), rental, customerId);
      console.log(`[deposit] Monthly subscription ${subscriptionId} in place for rental ${rentalId}`);
      subscriptionCreated = true;
    } catch (err) {
      const { type, statusCode } = err as { type?: string; statusCode?: number };
      // A concurrent request under the same key may be the one creating it;
      // give its database write a moment and check before alarming.
      if (type === 'StripeIdempotencyError' || statusCode === 409) await new Promise((r) => setTimeout(r, 1500));
      const again = await storage.getRental(rentalId);
      if (!again?.stripeSubscriptionId) {
        console.error(`[deposit] Subscription creation failed for rental ${rentalId}:`, err);
        await storage.createAuditLog({
          userId: null,
          actionType: 'subscription_creation_failed',
          entityType: 'rental',
          entityId: rentalId,
          description: `Monthly subscription could not be created after the first payment: ${err instanceof Error ? err.message : String(err)}. Stripe's webhook retries this; an admin can also retry from Billing Actions.`,
          isAdminEntry: false,
          ipAddress: null,
        });
      }
    }
  }

  // ── 4. Emails, then the audit entry that marks this payment as handled ────
  const latest = (await storage.getRental(rentalId)) ?? rental;
  if (announce) await sendFirstPaymentEmails(latest, opts);
  if (announce || subscriptionCreated) {
    const how = opts.offline
      ? `paid offline by ${opts.offline.method}${opts.offline.reference ? ` (reference: ${opts.offline.reference})` : ''}. Reason: ${opts.offline.reason}`
      : `Stripe payment ${paymentIntentId}`;
    const did = recorded === 'activated' ? 'rental activated' : recorded === 'recorded' ? 'recorded on an already active rental' : 'follow-up steps completed';
    await storage.createAuditLog({
      userId: userId ?? null,
      actionType: `deposit_finalized_${triggeredBy}`,
      entityType: 'rental',
      entityId: rentalId,
      description: `First payment${latest.firstPaymentAmount != null ? ` of ${formatCents(latest.firstPaymentAmount)}` : ''} received (${triggeredBy}): ${how}. Result: ${did}`
        + (subscriptionCreated ? ', monthly subscription created' : '')
        + (subscriptionBlockedNoConsent ? ', monthly subscription withheld (no renewal consent)' : ''),
      metadata: JSON.stringify({ paymentIntentId: paymentIntentId ?? null, depositAmount: latest.depositAmount, firstPaymentAmount: latest.firstPaymentAmount, ...(opts.offline ? { offline: opts.offline } : {}) }),
      isAdminEntry: triggeredBy === 'admin_manual',
      ipAddress: ipAddress ?? null,
    });
  }

  // Read from the row, not from what this caller did, so a repeated webhook
  // still reports a renter who agreed to monthly billing and is not billed.
  const needsSubscriptionRetry =
    LIVE_STATUSES.includes(latest.status) && latest.monthlyRate > 0 && !latest.stripeSubscriptionId && !!latest.renewalConsentAt;
  if (needsSubscriptionRetry) {
    console.warn(`[deposit] ALERT: rental ${rentalId} is active and consented but has no subscription.`);
  }

  return { outcome: recorded ?? 'already_paid', status: latest.status, subscriptionCreated, subscriptionBlockedNoConsent, needsSubscriptionRetry };
}

async function reportNoConsent(rental: Rental, opts: FinalizeDepositOptions): Promise<void> {
  console.warn(`[deposit] Rental ${rental.id}: paid, no renewal consent on file; subscription NOT created.`);
  await storage.createAuditLog({
    userId: opts.userId ?? null,
    actionType: 'subscription_blocked_no_consent',
    entityType: 'rental',
    entityId: rental.id,
    description: opts.offline
      ? 'First payment recorded offline, so no card or renewal consent is on file and no monthly subscription was created. The renter must start billing from the dashboard.'
      : `First payment finalized (${opts.triggeredBy}) but the rental has no renewal consent recorded; monthly subscription not created. The renter must start billing from the dashboard.`,
    isAdminEntry: opts.triggeredBy === 'admin_manual',
    ipAddress: opts.ipAddress ?? null,
  });
  try {
    const company = await storage.getCompany(rental.companyId);
    const trailer = await storage.getTrailer(rental.trailerId);
    const { sendSubscriptionBlockedNoConsentAdminEmail } = await import('./email-service');
    await sendSubscriptionBlockedNoConsentAdminEmail({
      rentalId: rental.id,
      companyName: company?.name ?? rental.companyId,
      trailerType: trailer?.type ?? 'Trailer',
      trailerVin: trailer?.vin ?? '',
      monthlyRate: rental.monthlyRate,
      servicePlanMonthly: rental.servicePlanMonthly,
    });
  } catch (emailErr) {
    console.error('[deposit] Could not send no-consent admin email:', emailErr);
  }
}

async function sendFirstPaymentEmails(rental: Rental, opts: FinalizeDepositOptions): Promise<void> {
  try {
    const company = await storage.getCompany(rental.companyId);
    const trailer = await storage.getTrailer(rental.trailerId);
    if (!company || !trailer) return;
    const { sendDepositConfirmedEmail, sendDepositReceivedAdminEmail } = await import('./email-service');
    const common = {
      rentalId: rental.id,
      companyName: company.name,
      trailerVin: trailer.vin ?? '',
      trailerType: trailer.type,
      monthlyRate: rental.monthlyRate,
      servicePlanMonthly: rental.servicePlanMonthly,
    };
    const results = await Promise.allSettled([
      sendDepositReceivedAdminEmail({ ...common, paymentIntentId: opts.paymentIntentId, offlineMethod: opts.offline?.method }),
      sendDepositConfirmedEmail({
        ...common,
        renterEmail: company.email,
        renterName: company.ownerName,
        subscriptionStarted: !!rental.stripeSubscriptionId,
        nextChargeAt: subscriptionTrialEnd(rental.startDate),
      }),
    ]);
    for (const r of results) if (r.status === 'rejected') console.error('[deposit] email failed:', r.reason);
  } catch (err) {
    console.error('[deposit] Email dispatch failed:', err);
  }
}
