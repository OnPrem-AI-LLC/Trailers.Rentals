/**
 * Attaching a Stripe subscription to a rental.
 *
 * Shared by the checkout.session.completed webhook, the dashboard's
 * return-from-Checkout call and create-subscription-session's "already live
 * in Stripe" lookup, so every path records the same consent and refuses the
 * same duplicates. Consent to automatic renewal travels in the Checkout
 * session's metadata (the renter ticked the box before Stripe's page opened)
 * and is written to the rental here, in the same update that attaches the
 * subscription: a subscription can never be attached without its consent
 * record, and an abandoned Checkout leaves no consent behind.
 */

import type Stripe from 'stripe';
import type { Rental } from '@shared/schema';
import { storage } from './storage';
import { getUncachableStripeClient } from './stripeClient';
import { monthlyPriceItems, type BillableRental } from './billing';
import { raiseActionRequired } from './action-required';
import { lastBilledMonthEnd, noticeEndsAt, subscriptionTrialEnd } from '@shared/renewal';
import { isClosed } from '@shared/rental-rules';

export type AttachSource = 'webhook' | 'client_return' | 'stripe_lookup';

export interface AttachInput {
  rental: Rental;
  subscriptionId: string;
  customerId?: string | null;
  /** Terms version from the Checkout session or subscription metadata. */
  renewalTermsVersion: string | null;
  /** When the renter agreed: session metadata, else the Stripe object's creation time. */
  renewalConsentAt: Date;
  source: AttachSource;
  checkoutSessionId?: string | null;
}

export type AttachResult =
  | { outcome: 'attached' }
  | { outcome: 'already_attached' }
  | { outcome: 'rental_closed' }
  | { outcome: 'duplicate_kept_existing'; existingSubscriptionId: string };

/** Stripe statuses under which a subscription can still invoice the customer. */
const ENDED_STATUSES: ReadonlySet<Stripe.Subscription.Status> = new Set<Stripe.Subscription.Status>(['canceled', 'incomplete_expired']);

export function isLiveSubscription(sub: Stripe.Subscription): boolean {
  return !ENDED_STATUSES.has(sub.status);
}

/**
 * The moment the renter agreed, as recorded in metadata by
 * create-subscription-session, else the Stripe object's own creation time.
 */
export function consentAtFromMetadata(metadata: Stripe.Metadata | null | undefined, createdSec: number): Date {
  const iso = metadata?.renewalConsentAt;
  if (iso) {
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date(createdSec * 1000);
}

/**
 * A subscription for this rental that Stripe still considers live, whatever
 * created it (deposit-service, Checkout, or an admin retry). Stripe, not the
 * rental row, is the source of truth for "already billing": the row is only
 * written once a webhook or return call lands.
 */
export async function findLiveSubscriptionForRental(
  stripe: Stripe,
  customerId: string,
  rentalId: string,
): Promise<Stripe.Subscription | null> {
  const list = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 20 });
  return list.data.find((s) => isLiveSubscription(s) && s.metadata?.rentalId === rentalId) ?? null;
}

/**
 * The date a subscription is scheduled to stop, read from Stripe's own object.
 * cancel_at covers both our 30-day-notice path (explicit cancel_at) and
 * cancel_at_period_end (Stripe fills cancel_at in); the item period end is
 * the fallback. Null means no cancellation is scheduled.
 *
 * After a renter's notice Stripe stops at the end of the last month it bills in
 * full, which is later than the notice (noticeSchedule). The notice date is the
 * one everybody is told, as long as Stripe's date is still the one set with it.
 */
export function scheduledEnd(sub: Stripe.Subscription): Date | null {
  if (!sub.cancel_at && !sub.cancel_at_period_end) return null;
  const { noticeEndsAt, noticeCancelAt } = sub.metadata ?? {};
  if (noticeEndsAt && sub.cancel_at && noticeCancelAt === String(sub.cancel_at)) return new Date(noticeEndsAt);
  const sec = sub.cancel_at ?? sub.items.data[0]?.current_period_end ?? null;
  return sec ? new Date(sec * 1000) : null;
}

/**
 * How to end a subscription after the renter's notice. A renewal that falls
 * within the notice is billed in full (CANCELLATION_POLICY), and Stripe
 * prorates a month it is told to stop inside, so it is told to stop where the
 * last billed month ends. Nothing more is billed after the notice either way.
 */
export function noticeSchedule(sub: Stripe.Subscription, noticeEnd: Date): { endsAt: Date; atPeriodEnd: boolean; update: Stripe.SubscriptionUpdateParams } {
  // Stripe API 2025-03+ keeps the billing period on the subscription item.
  // During the trial the period end is the trial end.
  const sec = sub.items.data[0]?.current_period_end ?? sub.trial_end;
  if (!sec) throw new Error(`Subscription ${sub.id} has no billing period`);
  const periodEnd = new Date(sec * 1000);
  // Emptied, so an earlier notice that was reversed is not mistaken for this one.
  if (periodEnd >= noticeEnd) return { endsAt: periodEnd, atPeriodEnd: true, update: { cancel_at_period_end: true, metadata: { noticeEndsAt: '', noticeCancelAt: '' } } };
  // The day a trial ends becomes the billing day.
  const anchorDay = sub.billing_cycle_anchor && sub.trial_end !== sec ? new Date(sub.billing_cycle_anchor * 1000).getUTCDate() : undefined;
  const cancelAt = Math.floor(lastBilledMonthEnd(periodEnd, noticeEnd, anchorDay).getTime() / 1000);
  return { endsAt: noticeEnd, atPeriodEnd: false, update: { cancel_at: cancelAt, metadata: { noticeEndsAt: noticeEnd.toISOString(), noticeCancelAt: String(cancelAt) } } };
}

/**
 * A notice the renter gave while there was no subscription applies to the one
 * that is set up afterwards. Returns when billing ends. Throws if Stripe refuses.
 */
export async function applyEarlierNotice(stripe: Stripe, rentalId: string, subscriptionId: string, noticeGivenAt: Date): Promise<Date> {
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  const { endsAt, update } = noticeSchedule(sub, noticeEndsAt(noticeGivenAt));
  await stripe.subscriptions.update(subscriptionId, update);
  await storage.updateRentalIfSubscription(rentalId, subscriptionId, { subscriptionCancelRequestedAt: noticeGivenAt, subscriptionEndsAt: endsAt });
  return endsAt;
}

/** The same after a subscription was attached: a failure is flagged, not thrown. */
export async function applyEarlierNoticeOrFlag(rental: Rental, subscriptionId: string): Promise<void> {
  if (!rental.noticeGivenAt) return;
  try {
    await applyEarlierNotice(await getUncachableStripeClient(), rental.id, subscriptionId, rental.noticeGivenAt);
  } catch (err) {
    console.error(`[subscription] rental ${rental.id}: could not apply the renter's notice to ${subscriptionId}:`, err);
    await raiseActionRequired({
      rentalId: rental.id,
      actionType: 'notice_not_applied',
      title: 'monthly billing ignores the notice',
      message: `The renter gave notice on ${rental.noticeGivenAt.toISOString().slice(0, 10)}, but Stripe did not accept an end date for the new subscription ${subscriptionId}. Set its end in the Stripe dashboard.`,
      dedupeKey: subscriptionId,
    });
  }
}

/** The recorded subscription as Stripe has it, or null once it has ended there. */
export async function retrieveLiveSubscription(stripe: Stripe, id: string): Promise<Stripe.Subscription | null> {
  try {
    const sub = await stripe.subscriptions.retrieve(id);
    return isLiveSubscription(sub) ? sub : null;
  } catch (err) {
    if ((err as { code?: string }).code === 'resource_missing') return null;
    throw err;
  }
}

/**
 * Bill this rental's rate and Service Plan from the next billing date. The
 * billing day, any days already paid for and any scheduled end stay as they
 * are. Only `prorate` adds a charge or credit for the current month. Returns
 * when the next charge falls due, or null when billing stops before it.
 */
export async function changeSubscriptionPrices(
  stripe: Stripe,
  sub: Stripe.Subscription,
  rental: BillableRental,
  opts: { prorate: boolean },
): Promise<Date | null> {
  const isPlan = (item: Stripe.SubscriptionItem) => item.price.metadata?.type === 'service_plan';
  const planItem = sub.items.data.find(isPlan);
  const rentItems = sub.items.data.filter((item) => !isPlan(item));
  if (rentItems.length !== 1) {
    throw new Error(`Subscription ${sub.id} has ${rentItems.length} rent lines instead of one; change it in the Stripe dashboard`);
  }

  const [rentPrice, planPrice] = await monthlyPriceItems(stripe, rental, { idempotent: true });
  const items: Stripe.SubscriptionUpdateParams.Item[] = [{ id: rentItems[0].id, ...rentPrice }];
  if (planPrice) items.push({ ...(planItem ? { id: planItem.id } : {}), ...planPrice });
  else if (planItem) items.push({ id: planItem.id, deleted: true });

  const updated = await stripe.subscriptions.update(sub.id, {
    items,
    proration_behavior: opts.prorate ? 'create_prorations' : 'none',
  });
  const next = updated.items.data[0]?.current_period_end ?? null;
  const end = scheduledEnd(updated);
  if (!next || (end && end.getTime() <= next * 1000)) return null;
  return new Date(next * 1000);
}

/**
 * Create the rental's monthly subscription and record it on the row. Used
 * when the pickup is confirmed, when the first payment comes in after it, and
 * by the admin's retry. A subscription Stripe
 * already has for this rental is adopted instead (an earlier attempt whose
 * database write was lost, or one older than Stripe's idempotency window).
 *
 * The first charge falls 30 days after the pickup, counted from the stored
 * start date and not from the clock, so concurrent callers send
 * identical parameters under the shared idempotency key. Without a start date
 * nobody can say what the first payment covers, so nothing is charged.
 *
 * `attached` is true for the one caller that put it on the rental.
 */
export async function createMonthlySubscription(stripe: Stripe, rental: Rental, customerId: string): Promise<{ subscriptionId: string; attached: boolean }> {
  if (!rental.startDate) throw new Error('This rental has no start date, so the first monthly charge cannot be dated. Confirm the pickup first.');
  let subscriptionId = (await findLiveSubscriptionForRental(stripe, customerId, rental.id))?.id;
  if (!subscriptionId) {
    const items = await monthlyPriceItems(stripe, rental, { idempotent: true });
    const trialEnd = subscriptionTrialEnd(rental.startDate);
    const trialEndSec = trialEnd ? Math.floor(trialEnd.getTime() / 1000) : null;
    const subscription = await stripe.subscriptions.create(
      {
        customer: customerId,
        items,
        metadata: { rentalId: rental.id, type: 'monthly_rental', renewalTermsVersion: rental.renewalTermsVersion ?? '' },
        payment_settings: { payment_method_types: ['card'], save_default_payment_method: 'on_subscription' },
        proration_behavior: 'none',
        ...(trialEndSec ? { trial_end: trialEndSec } : {}),
      },
      { idempotencyKey: `sub_create_rental_${rental.id}_${rental.monthlyRate}_${rental.servicePlanMonthly}_${trialEndSec ?? 'now'}` },
    );
    subscriptionId = subscription.id;
  }

  // A fresh subscription has no pending cancellation; clear any stale schedule.
  const row = await storage.attachSubscriptionIfUnset(rental.id, subscriptionId, {
    subscriptionCancelRequestedAt: null,
    subscriptionEndsAt: null,
  });
  if (!row && (await storage.getRental(rental.id))?.stripeSubscriptionId !== subscriptionId) {
    throw new Error(`Subscription ${subscriptionId} exists in Stripe but the rental already records another one; cancel the duplicate in the Stripe dashboard`);
  }
  if (row) await applyEarlierNoticeOrFlag(row, subscriptionId);
  return { subscriptionId, attached: !!row };
}

/**
 * Expire every open subscription Checkout session for this rental so that a
 * session left in another tab cannot be completed after a new one is created.
 * A session that is being completed concurrently refuses to expire; that is
 * fine, the new one is the duplicate then and attach() keeps the first.
 */
export async function expireOpenCheckoutSessions(stripe: Stripe, customerId: string, rentalId: string): Promise<number> {
  const open = await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 20 });
  let expired = 0;
  for (const s of open.data) {
    if (s.mode !== 'subscription' || s.metadata?.rentalId !== rentalId) continue;
    try {
      await stripe.checkout.sessions.expire(s.id);
      expired++;
    } catch (err) {
      console.warn(`[subscription] could not expire Checkout session ${s.id}:`, err instanceof Error ? err.message : err);
    }
  }
  return expired;
}

/**
 * Record that a subscription has ended, whoever ended it: the id is cleared
 * (only while the row still carries it, so a newer attach is never clobbered),
 * the actual end is kept so the dashboard can say "monthly billing ended
 * <date>", and the renewal consent is revoked, because it covered the
 * subscription that just ended: starting billing again needs a fresh
 * agreement, so no admin path can re-enrol the renter silently.
 */
export async function markSubscriptionEnded(rental: Rental, opts: {
  subscriptionId: string;
  endedAt: Date;
  how: string;
  userId?: string | null;
  isAdminEntry?: boolean;
  ipAddress?: string | null;
}): Promise<boolean> {
  const row = await storage.updateRentalIfSubscription(rental.id, opts.subscriptionId, {
    stripeSubscriptionId: null,
    subscriptionEndsAt: opts.endedAt,
    renewalConsentAt: null,
    renewalTermsVersion: null,
  });
  if (!row) return false; // the row no longer records this subscription; nothing to end
  await storage.createAuditLog({
    userId: opts.userId ?? null,
    actionType: 'subscription_cancelled',
    entityType: 'rental',
    entityId: rental.id,
    description: `Stripe subscription ${opts.subscriptionId} ended ${opts.endedAt.toISOString()} (${opts.how})`
      + (rental.subscriptionCancelRequestedAt ? ` following renter cancellation request of ${rental.subscriptionCancelRequestedAt.toISOString()}` : '')
      + (rental.subscriptionEndsAt ? `; scheduled end was ${rental.subscriptionEndsAt.toISOString()}` : '')
      + '. Renewal consent cleared; billing can only restart from the renter dashboard with a fresh agreement.',
    isAdminEntry: !!opts.isAdminEntry,
    ipAddress: opts.ipAddress ?? null,
  });
  return true;
}

/**
 * Cancel the rental's subscription in Stripe now and record the end state.
 * Tolerates a subscription Stripe has already ended (the row is still
 * cleared). Used by every app-initiated cancellation so none of them leaves
 * consent on file for a subscription that no longer exists.
 */
export async function cancelSubscriptionNow(rental: Rental, opts: {
  how: string;
  userId?: string | null;
  isAdminEntry?: boolean;
  ipAddress?: string | null;
}): Promise<{ endedAt: Date } | null> {
  const subId = rental.stripeSubscriptionId;
  if (!subId) return null;
  const stripe = await getUncachableStripeClient();
  let endedAt = new Date();
  try {
    const sub = await stripe.subscriptions.cancel(subId);
    if (sub.ended_at) endedAt = new Date(sub.ended_at * 1000);
  } catch (err) {
    const code = (err as { code?: string }).code;
    const msg = err instanceof Error ? err.message : '';
    if (code !== 'resource_missing' && !/canceled subscription/i.test(msg)) throw err;
    // Already ended in Stripe: fall through and clear the row.
  }
  await markSubscriptionEnded(rental, { subscriptionId: subId, endedAt, ...opts });
  return { endedAt };
}

export async function attachSubscriptionToRental(input: AttachInput): Promise<AttachResult> {
  const { rental, subscriptionId: subId, source } = input;
  if (rental.stripeSubscriptionId === subId) return { outcome: 'already_attached' };

  // A Checkout page finished in the moment the rental was being closed.
  if (isClosed(rental)) {
    if (await retrieveLiveSubscription(await getUncachableStripeClient(), subId)) {
      await raiseActionRequired({
        rentalId: rental.id,
        actionType: 'subscription_on_closed_rental',
        title: 'monthly billing started on a closed rental',
        message: `Stripe subscription ${subId} was set up for a rental that is ${rental.status}. It is not attached to the rental. Cancel it in the Stripe dashboard and refund any charge.`,
        dedupeKey: subId,
      });
    }
    return { outcome: 'rental_closed' };
  }

  const termsVersion = input.renewalTermsVersion ?? rental.renewalTermsVersion ?? null;
  const data = {
    ...(input.customerId && !rental.stripeCustomerId ? { stripeCustomerId: input.customerId } : {}),
    renewalConsentAt: input.renewalConsentAt,
    renewalTermsVersion: termsVersion,
    // A fresh subscription has no pending cancellation and no past end.
    subscriptionCancelRequestedAt: null,
    subscriptionEndsAt: null,
  };

  // Compare-and-set: the webhook and the dashboard's return call race each
  // other, and only the one whose UPDATE lands on an empty row attaches,
  // audits and emails. The loser re-reads and finds either this id (done)
  // or another one (duplicate handling below).
  let won = await storage.attachSubscriptionIfUnset(rental.id, subId, data);
  if (!won) {
    const now = await storage.getRental(rental.id);
    if (!now || now.stripeSubscriptionId === subId) return { outcome: 'already_attached' };
    const existingId = now.stripeSubscriptionId!;

    // Never silently replace a live subscription: the one dropped from the
    // rental would keep invoicing with nothing pointing at it. Only a
    // subscription Stripe says has ended may be replaced (its .deleted
    // webhook was missed).
    const stripe = await getUncachableStripeClient();
    let existingLive = false;
    let existingEndedAt = new Date();
    try {
      const existing = await stripe.subscriptions.retrieve(existingId);
      existingLive = isLiveSubscription(existing);
      if (existing.ended_at) existingEndedAt = new Date(existing.ended_at * 1000);
    } catch (err) {
      if ((err as { code?: string }).code !== 'resource_missing') throw err;
    }
    if (existingLive) {
      const where = `${source}${input.checkoutSessionId ? `, Checkout session ${input.checkoutSessionId}` : ''}`;
      console.error(`[subscription] rental ${rental.id}: duplicate subscription ${subId} (${where}); keeping ${existingId}`);
      await storage.createAuditLog({
        userId: rental.userId ?? null,
        actionType: 'duplicate_subscription_detected',
        entityType: 'rental',
        entityId: rental.id,
        description: `ACTION REQUIRED: Stripe subscription ${subId} (${where}) was created for a rental that already has live subscription ${existingId}. The existing one was kept; ${subId} is NOT attached and must be cancelled, and any charge refunded, in the Stripe dashboard.`,
        isAdminEntry: false,
        ipAddress: null,
      });
      try {
        const company = await storage.getCompany(rental.companyId);
        const { sendDuplicateSubscriptionAdminEmail } = await import('./email-service');
        await sendDuplicateSubscriptionAdminEmail({
          rentalId: rental.id,
          companyName: company?.name ?? rental.companyId,
          keptSubscriptionId: existingId,
          duplicateSubscriptionId: subId,
        });
      } catch (emailErr) {
        console.error('[subscription] duplicate-subscription admin email failed:', emailErr);
      }
      return { outcome: 'duplicate_kept_existing', existingSubscriptionId: existingId };
    }
    // The recorded subscription is over: record that, then attach this one.
    await markSubscriptionEnded(now, { subscriptionId: existingId, endedAt: existingEndedAt, how: `found already ended in Stripe while attaching ${subId} (${source})` });
    won = await storage.attachSubscriptionIfUnset(rental.id, subId, data);
    if (!won) return { outcome: 'already_attached' }; // another caller got there in between
  }

  await applyEarlierNoticeOrFlag(won, subId);
  await storage.createAuditLog({
    userId: rental.userId ?? null,
    actionType: 'subscription_created_by_checkout',
    entityType: 'rental',
    entityId: rental.id,
    description: `Monthly subscription ${subId} attached (${source}${input.checkoutSessionId ? `, Checkout session ${input.checkoutSessionId}` : ''}); renewal consent ${input.renewalConsentAt.toISOString()}, terms version ${termsVersion ?? 'unknown'}.`,
    isAdminEntry: false,
    ipAddress: null,
  });

  try {
    const user = rental.userId ? await storage.getUser(rental.userId) : null;
    const trailer = await storage.getTrailer(rental.trailerId);
    const company = await storage.getCompany(rental.companyId);
    const renterEmail = user?.username ?? company?.email ?? null;
    if (renterEmail) {
      const displayName = user
        ? [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username
        : company?.ownerName ?? company?.name ?? renterEmail;
      const { sendSubscriptionStartedEmail, trailerFields } = await import('./email-service');
      // The date comes from Stripe, so the email and the charge cannot disagree.
      const stripe = await getUncachableStripeClient();
      const sub = await stripe.subscriptions.retrieve(subId);
      const firstChargeAt = sub.status === 'trialing' && sub.trial_end ? new Date(sub.trial_end * 1000) : null;
      await sendSubscriptionStartedEmail({
        rentalId: rental.id,
        renterEmail,
        renterName: displayName,
        companyName: company?.name ?? displayName,
        ...trailerFields(trailer),
        monthlyRate: rental.monthlyRate,
        servicePlanMonthly: rental.servicePlanMonthly,
        renewalTermsVersion: termsVersion,
        firstChargeAt,
      });
    } else {
      console.warn(`[subscription] rental ${rental.id}: no recipient for the subscription-started email`);
    }
  } catch (emailErr) {
    console.error('[subscription] subscription-started email failed:', emailErr);
  }

  return { outcome: 'attached' };
}
