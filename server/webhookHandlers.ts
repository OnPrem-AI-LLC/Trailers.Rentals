import { getStripeClient } from './stripeClient';
import { finalizeDepositPayment } from './deposit-service';
import { isFirstPaymentFor, paymentFromIntent } from './first-payment';
import { storage } from './storage';
import { sendMonthlyInvoiceEmail } from './email-service';
import { attachSubscriptionToRental, consentAtFromMetadata, markSubscriptionEnded } from './subscription-service';
import { COMPANY } from '@shared/constants';
import { formatCents } from '@shared/pricing';
import type { Rental } from '@shared/schema';
import type Stripe from 'stripe';

const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

/** Extract subscription ID from an Invoice (Stripe v20+ moved it to parent.subscription_details) */
function getInvoiceSubscriptionId(inv: Stripe.Invoice): string | null {
  const sub = inv.parent?.subscription_details?.subscription;
  if (!sub) return null;
  return typeof sub === 'string' ? sub : sub.id;
}

function idOf(ref: string | { id: string } | null | undefined): string | null {
  if (!ref) return null;
  return typeof ref === 'string' ? ref : ref.id;
}

/**
 * The date a subscription is scheduled to stop, read from Stripe's own object.
 * cancel_at covers both our 30-day-notice path (explicit cancel_at) and
 * cancel_at_period_end (Stripe fills cancel_at in); the item period end is
 * the fallback. Null means no cancellation is scheduled.
 */
function scheduledEnd(sub: Stripe.Subscription): Date | null {
  if (!sub.cancel_at && !sub.cancel_at_period_end) return null;
  const sec = sub.cancel_at ?? sub.items.data[0]?.current_period_end ?? null;
  return sec ? new Date(sec * 1000) : null;
}

/** The request itself is bad (signature or body): 400, and retrying cannot help. */
export class WebhookRequestError extends Error {}

/**
 * The rental an invoice bills. The first invoice of a subscription can arrive
 * before the subscription id is written to the rental; the subscription's own
 * metadata names the rental then. A rental that records a different
 * subscription is not matched: that invoice belongs to a duplicate.
 */
async function rentalForInvoice(inv: Stripe.Invoice, subId: string): Promise<Rental | undefined> {
  const bySubscription = await storage.getRentalBySubscriptionId(subId);
  if (bySubscription) return bySubscription;
  const rentalId = inv.parent?.subscription_details?.metadata?.rentalId;
  const rental = rentalId ? await storage.getRental(rentalId) : undefined;
  return rental && !rental.stripeSubscriptionId ? rental : undefined;
}

function billingPeriodOf(inv: Stripe.Invoice): string {
  const periodEnd = inv.period_end ? new Date(inv.period_end * 1000) : new Date();
  return periodEnd.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: COMPANY.timeZone });
}

/**
 * Run a handler's effects once per Stripe event. Stripe can deliver an event
 * more than once, and now does so on purpose after a failure. The audit entry
 * is the last step and carries the event id, so it marks the event as done.
 */
async function oncePerEvent(
  event: Stripe.Event,
  rental: Rental,
  actionType: string,
  description: string,
  effects?: () => Promise<void>,
): Promise<void> {
  const done = await storage.hasAuditLog({
    entityType: 'rental',
    entityId: rental.id,
    actionTypes: [actionType],
    metadata: { key: 'stripeEventId', value: event.id },
  });
  if (done) {
    console.log(`[webhook] ${event.type} ${event.id} was already handled`);
    return;
  }
  await effects?.();
  await storage.createAuditLog({
    userId: null,
    actionType,
    entityType: 'rental',
    entityId: rental.id,
    description,
    metadata: JSON.stringify({ stripeEventId: event.id }),
    isAdminEntry: false,
    ipAddress: null,
  });
}

export class WebhookHandlers {
  /**
   * Verify and handle one Stripe event. Anything thrown other than
   * WebhookRequestError becomes a 500, and Stripe delivers the event again.
   * So throw for what a retry can fix, and return for what it cannot (a
   * payment for a cancelled rental is flagged for a person instead).
   */
  static async processWebhook(payload: Buffer, signature: string): Promise<void> {
    if (!Buffer.isBuffer(payload)) {
      throw new Error(
        'STRIPE WEBHOOK ERROR: Payload must be a Buffer. ' +
        'This usually means express.json() parsed the body before this handler. ' +
        'FIX: Ensure webhook route is registered BEFORE app.use(express.json()).'
      );
    }

    if (!webhookSecret) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not set');
    }

    // Verify signature and parse event using Stripe SDK
    const stripe = getStripeClient();
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(payload, signature, webhookSecret);
    } catch (err) {
      throw new WebhookRequestError(`Webhook signature verification failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    try {
      await handleEvent(stripe, event);
    } catch (err) {
      console.error(`[webhook] ${event.type} ${event.id} failed; Stripe will retry:`, err);
      throw err;
    }
  }
}

async function handleEvent(stripe: Stripe, event: Stripe.Event): Promise<void> {
  switch (event.type) {
    // ── First payment ────────────────────────────────────────────────────────
    case 'payment_intent.succeeded': {
      const pi = event.data.object;
      const rentalId = pi.metadata?.rentalId;
      if (!rentalId || !isFirstPaymentFor(pi, rentalId)) return;
      const result = await finalizeDepositPayment({ rentalId, ...paymentFromIntent(pi), triggeredBy: 'webhook' });
      console.log(`[webhook] first payment for rental ${rentalId}:`, result);
      if (result.needsSubscriptionRetry) {
        throw new Error(`Rental ${rentalId} is active but its monthly subscription could not be created`);
      }
      return;
    }

    // ── Subscription set up from the dashboard (Checkout, mode=subscription) ──
    case 'checkout.session.completed': {
      // The dashboard's return call may already have attached this
      // subscription; attach() is idempotent and refuses duplicates. Consent
      // (time and terms version) comes from the session metadata that
      // create-subscription-session wrote when the renter ticked the box.
      const session = event.data.object;
      const rentalId = session.metadata?.rentalId;
      if (session.mode !== 'subscription' || !rentalId) return;
      const subId = idOf(session.subscription);
      const rental = await storage.getRental(rentalId);
      if (!rental) {
        console.warn(`[webhook] checkout.session.completed: rental ${rentalId} not found`);
        return;
      }
      if (!subId) {
        console.warn(`[webhook] checkout.session.completed: session ${session.id} has no subscription`);
        return;
      }
      const result = await attachSubscriptionToRental({
        rental,
        subscriptionId: subId,
        customerId: idOf(session.customer),
        renewalTermsVersion: session.metadata?.renewalTermsVersion ?? null,
        renewalConsentAt: consentAtFromMetadata(session.metadata, session.created),
        source: 'webhook',
        checkoutSessionId: session.id,
      });
      console.log(`[webhook] checkout.session.completed: rental ${rentalId}, subscription ${subId}: ${result.outcome}`);
      return;
    }

    // ── Monthly invoices ─────────────────────────────────────────────────────
    case 'invoice.paid': {
      const inv = event.data.object;
      const subId = getInvoiceSubscriptionId(inv);
      // A subscription that starts with days already paid for opens with a $0
      // invoice, which is finalized and paid at once. Nothing was charged.
      if (!subId || inv.amount_paid === 0) return;
      const rental = await rentalForInvoice(inv, subId);
      if (!rental) {
        console.warn(`[webhook] invoice.paid: no rental found for subscription ${subId}`);
        return;
      }
      await oncePerEvent(event, rental, 'recurring_payment_received',
        `Recurring monthly invoice paid: ${formatCents(inv.amount_paid)} for ${billingPeriodOf(inv)}. Invoice: ${inv.id}`);
      return;
    }

    case 'invoice.finalized': {
      const inv = event.data.object;
      const subId = getInvoiceSubscriptionId(inv);
      // Skipped on the amount, not on billing_reason: billing restarted from
      // the dashboard after the first 30 days opens with a real charge.
      if (!subId || inv.amount_due === 0) return;
      const rental = await rentalForInvoice(inv, subId);
      if (!rental) {
        console.warn(`[webhook] invoice.finalized: no rental found for subscription ${subId}`);
        return;
      }
      await oncePerEvent(event, rental, 'invoice_finalized',
        `Monthly invoice finalized: ${formatCents(inv.amount_due)} for ${billingPeriodOf(inv)}. Invoice: ${inv.id}`,
        () => emailInvoice(inv, rental));
      return;
    }

    case 'invoice.payment_failed': {
      const inv = event.data.object;
      const subId = getInvoiceSubscriptionId(inv);
      console.warn(`[webhook] Invoice payment FAILED: ${inv.id} (subscription: ${subId ?? 'none'})`);
      const rental = subId ? await rentalForInvoice(inv, subId) : undefined;
      if (!rental) return;
      await oncePerEvent(event, rental, 'recurring_payment_failed',
        `Recurring payment FAILED: ${formatCents(inv.amount_due)}, invoice ${inv.id}, attempt #${inv.attempt_count ?? 1}. Check Stripe dashboard.`);
      return;
    }

    // ── Subscription lifecycle ───────────────────────────────────────────────
    case 'customer.subscription.deleted': {
      // This is the only event that means billing has actually ended. For a
      // renter-requested cancellation Stripe sends it at the scheduled end,
      // after the earlier .updated event that merely scheduled it.
      const sub = event.data.object;
      const rental = await storage.getRentalBySubscriptionId(sub.id);
      if (!rental) return;
      const endedAt = sub.ended_at ? new Date(sub.ended_at * 1000) : new Date();
      // Same end state as every app-initiated cancellation: id cleared,
      // actual end kept for the dashboard, renewal consent revoked.
      await markSubscriptionEnded(rental, { subscriptionId: sub.id, endedAt, how: 'webhook event' });
      return;
    }

    case 'customer.subscription.updated': {
      const stale = event.data.object;
      const rental = await storage.getRentalBySubscriptionId(stale.id);
      if (!rental) return;
      // Webhooks can arrive out of order, so the event payload may describe
      // an older state. Re-fetch and mirror cancel state only from the
      // fresh object. If the subscription is gone, .deleted owns the update.
      let sub: Stripe.Subscription;
      try {
        sub = await stripe.subscriptions.retrieve(stale.id);
      } catch (fetchErr) {
        if ((fetchErr as { code?: string }).code !== 'resource_missing') throw fetchErr;
        console.warn(`[webhook] customer.subscription.updated: ${stale.id} no longer exists; skipping`);
        return;
      }
      if (sub.status === 'canceled') {
        console.log(`[webhook] customer.subscription.updated: ${sub.id} already canceled; leaving to .deleted`);
        return;
      }

      // A scheduled cancellation keeps the subscription (and the rental)
      // active until the end date; only .deleted ends it. Mirroring here
      // also covers cancellations made in the Stripe dashboard, and clears
      // a schedule that was reversed before it took effect.
      const endsAt = scheduledEnd(sub);
      let scheduleNote = '';
      if (endsAt) {
        await storage.updateRental(rental.id, {
          subscriptionCancelRequestedAt: rental.subscriptionCancelRequestedAt ?? new Date(),
          subscriptionEndsAt: endsAt,
        });
        scheduleNote = ` Scheduled to end ${endsAt.toISOString()}; billing continues until then.`;
      } else if (sub.cancel_at_period_end || sub.cancel_at) {
        // Scheduled, but Stripe gave no usable date; keep what we have.
        scheduleNote = ' Scheduled to end at period end.';
      } else if (rental.subscriptionCancelRequestedAt || rental.subscriptionEndsAt) {
        await storage.updateRental(rental.id, {
          subscriptionCancelRequestedAt: null,
          subscriptionEndsAt: null,
        });
        scheduleNote = ' Pending cancellation was reversed; billing continues.';
      }
      await oncePerEvent(event, rental, 'subscription_updated',
        `Stripe subscription ${sub.id} updated, status: ${sub.status}.${scheduleNote}`);
      return;
    }
  }
}

/** A failed email is logged (and shows in the admin email log), not retried by Stripe. */
async function emailInvoice(inv: Stripe.Invoice, rental: Rental): Promise<void> {
  try {
    const user = rental.userId ? await storage.getUser(rental.userId) : null;
    const trailer = await storage.getTrailer(rental.trailerId);
    const company = rental.companyId ? await storage.getCompany(rental.companyId) : null;
    const renterEmail = user?.username ?? company?.email ?? null;
    if (!trailer || !renterEmail) {
      console.warn(`[webhook] invoice.finalized: no recipient for rental ${rental.id}; skipping email`);
      return;
    }
    const displayName = user
      ? [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username
      : company?.name ?? renterEmail;
    await sendMonthlyInvoiceEmail({
      rentalId: rental.id,
      renterEmail,
      renterName: displayName,
      companyName: company?.name ?? displayName,
      trailerType: trailer.type,
      trailerVin: trailer.vin ?? '',
      amount: inv.amount_due,
      monthlyRate: rental.monthlyRate,
      servicePlanMonthly: rental.servicePlanMonthly,
      invoiceUrl: inv.hosted_invoice_url ?? null,
      pdfUrl: inv.invoice_pdf ?? null,
      billingPeriod: billingPeriodOf(inv),
    });
  } catch (emailErr) {
    console.error('[webhook] Failed to send invoice finalized email:', emailErr);
  }
}
