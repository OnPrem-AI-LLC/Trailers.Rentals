import { getStripeClient } from './stripeClient';
import { finalizeDepositPayment } from './deposit-service';
import { isFirstPaymentFor, isReserveFeeFor, paymentFromIntent } from './first-payment';
import { storage } from './storage';
import { sendMonthlyInvoiceEmail, trailerFields } from './email-service';
import { attachSubscriptionToRental, consentAtFromMetadata, markSubscriptionEnded, scheduledEnd } from './subscription-service';
import { finishScheduledCancellation } from './rental-service';
import { raiseActionRequired } from './action-required';
import { clearIfSettled, renterOf, reportUnpaidInvoice } from './payment-overdue';
import { recordDispute, recordRefunds } from './refunds';
import { recordReserveFee } from './reservation';
import { idOf, invoiceSubscriptionId, invoiceSubscriptionMetadata } from './stripe-invoice';
import { COMPANY } from '@shared/constants';
import { isClosed } from '@shared/rental-rules';
import { formatCents } from '@shared/pricing';
import type { Rental } from '@shared/schema';
import type Stripe from 'stripe';

const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

/** The request itself is bad (signature or body): 400, and retrying cannot help. */
export class WebhookRequestError extends Error {}

/** Another delivery of this event is being handled right now: 409, and Stripe asks again later. */
export class WebhookBusyError extends Error {}

/**
 * Events are handled one after another. Stripe sends several about the same
 * thing within one second (a refund is also a change of its charge, a failed
 * charge a change of its subscription), and each must see what the one before
 * it wrote. They do not all name the customer, so there is one line for all.
 */
let line: Promise<void> = Promise.resolve();
function inOrder(handle: () => Promise<void>): Promise<void> {
  const mine = line.then(handle);
  line = mine.catch(() => {}); // the caller reports it
  return mine;
}

/**
 * The rental an invoice bills. The first invoice of a subscription can arrive
 * before the subscription id is written to the rental; the subscription's own
 * metadata names the rental then. A rental that records a different
 * subscription is not matched: that invoice belongs to a duplicate. A one-off
 * invoice an admin sent has no subscription and names the rental itself.
 */
async function rentalForInvoice(inv: Stripe.Invoice, subId: string | null): Promise<Rental | undefined> {
  if (!subId) return inv.metadata?.rentalId ? storage.getRental(inv.metadata.rentalId) : undefined;
  const bySubscription = await storage.getRentalBySubscriptionId(subId);
  if (bySubscription) return bySubscription;
  const { rentalId } = invoiceSubscriptionMetadata(inv);
  const rental = rentalId ? await storage.getRental(rentalId) : undefined;
  return rental && !rental.stripeSubscriptionId ? rental : undefined;
}

/** Found by the invoice alone: the rental may have another subscription by now. */
async function clearOverdue(stripe: Stripe, inv: Stripe.Invoice): Promise<void> {
  const flagged = inv.id ? await storage.getRentalByOverdueInvoice(inv.id) : undefined;
  if (flagged) await clearIfSettled(stripe, flagged);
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

    const claim = await storage.claimOnce(event.id, event.type);
    if (claim === 'done') {
      console.log(`[webhook] ${event.type} ${event.id} was already handled`);
      return;
    }
    if (claim === 'busy') throw new WebhookBusyError(`${event.type} ${event.id} is being handled`);
    try {
      await inOrder(() => handleEvent(stripe, event));
      await storage.finishOnce(event.id);
    } catch (err) {
      await storage.releaseOnce(event.id).catch((e) => console.error(`[webhook] could not release ${event.id}:`, e));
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
      if (rentalId && isReserveFeeFor(pi, rentalId)) {
        await recordReserveFee(rentalId, pi.id);
        return;
      }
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
      const subId = invoiceSubscriptionId(inv);
      // Before the amount is looked at: one settled outside Stripe shows nothing paid.
      await clearOverdue(stripe, inv);
      const rental = await rentalForInvoice(inv, subId);
      if (!rental) {
        console.warn(`[webhook] invoice.paid: no rental found for invoice ${inv.id} (subscription: ${subId ?? 'none'})`);
        return;
      }
      // A subscription that starts with days already paid for opens with a $0
      // invoice, which is finalized and paid at once. Nothing was charged.
      if (inv.amount_paid === 0) return;
      await oncePerEvent(event, rental, subId ? 'recurring_payment_received' : 'invoice_paid', subId
        ? `Recurring monthly invoice paid: ${formatCents(inv.amount_paid)} for ${billingPeriodOf(inv)}. Invoice: ${inv.id}`
        : `One-off invoice paid: ${formatCents(inv.amount_paid)}. Invoice: ${inv.id}`);
      return;
    }

    case 'invoice.voided':
    case 'invoice.marked_uncollectible':
      return clearOverdue(stripe, event.data.object);

    case 'invoice.finalized': {
      const inv = event.data.object;
      const subId = invoiceSubscriptionId(inv);
      // A one-off invoice is emailed by Stripe itself. Skipped on the amount, not on billing_reason: billing restarted from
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

    // A charge was refused, or a one-off invoice passed its due date.
    case 'invoice.payment_failed':
    case 'invoice.overdue': {
      const inv = event.data.object;
      const subId = invoiceSubscriptionId(inv);
      console.warn(`[webhook] ${event.type}: ${inv.id} (subscription: ${subId ?? 'none'})`);
      const rental = await rentalForInvoice(inv, subId);
      if (!rental) return;
      // Refused on Stripe's Checkout page, where the renter is looking at it and
      // can try another card. No billing has started yet. (Only Checkout writes
      // the consent into the subscription.)
      if (inv.billing_reason === 'subscription_create' && !rental.stripeSubscriptionId && invoiceSubscriptionMetadata(inv).renewalConsentAt) return;
      await reportUnpaidInvoice(stripe, rental, inv.id!, event.id);
      return;
    }

    // ── Money going back ─────────────────────────────────────────────────────
    case 'charge.refunded':
      return recordRefunds(stripe, event.data.object.id);

    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed':
    case 'charge.refund.updated': {
      const chargeId = idOf(event.data.object.charge);
      if (chargeId) await recordRefunds(stripe, chargeId);
      return;
    }

    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.closed':
      return recordDispute(stripe, event.data.object.id);

    // ── Subscription lifecycle ───────────────────────────────────────────────
    case 'customer.subscription.deleted': {
      // This is the only event that means billing has actually ended. For a
      // renter-requested cancellation Stripe sends it at the scheduled end,
      // after the earlier .updated event that merely scheduled it.
      const sub = event.data.object;
      const recorded = await storage.getRentalBySubscriptionId(sub.id);
      // A delivery that recorded the end and then failed is repeated, and by
      // then the rental no longer names the subscription.
      const named = !recorded && sub.metadata?.rentalId ? await storage.getRental(sub.metadata.rentalId) : undefined;
      const rental = recorded ?? (named && !named.stripeSubscriptionId ? named : undefined);
      if (!rental) return;
      const endedAt = sub.ended_at ? new Date(sub.ended_at * 1000) : new Date();
      // Same end state as every app-initiated cancellation: id cleared,
      // actual end kept for the dashboard, renewal consent revoked.
      await markSubscriptionEnded(rental, { subscriptionId: sub.id, endedAt, how: 'webhook event' });
      await finishScheduledCancellation(rental.id);
      await reportEndedByStripe(rental, sub);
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

      // The first charge was never paid and Stripe gave up: nothing bills this rental.
      if (sub.status === 'incomplete_expired') {
        await markSubscriptionEnded(rental, { subscriptionId: sub.id, endedAt: sub.ended_at ? new Date(sub.ended_at * 1000) : new Date(), how: 'first charge never paid' });
        await reportEndedByStripe(rental, sub);
        return;
      }

      // The invoice events say the same; this covers one that was missed.
      const latest = idOf(sub.latest_invoice);
      if ((sub.status === 'past_due' || sub.status === 'unpaid') && latest) await reportUnpaidInvoice(stripe, rental, latest, event.id);
      else if (rental.overdueInvoiceId) await clearIfSettled(stripe, rental);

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
          cancelWhenBillingEnds: false,
        });
        scheduleNote = ' Pending cancellation was reversed; billing continues.';
      }
      await oncePerEvent(event, rental, 'subscription_updated',
        `Stripe subscription ${sub.id} updated, status: ${sub.status}.${scheduleNote}`);
      return;
    }

    default:
      console.log(`[webhook] ${event.type} is not used by this site`);
  }
}

/**
 * Stripe ends a subscription by itself after too many failed charges, or after
 * a dispute. One an admin or the renter ended needs no alarm.
 */
async function reportEndedByStripe(rental: Rental, sub: Stripe.Subscription): Promise<void> {
  const why = sub.cancellation_details?.reason;
  if (sub.status !== 'incomplete_expired' && why !== 'payment_failed' && why !== 'payment_disputed') return;
  if (isClosed(rental)) return;
  await raiseActionRequired({
    rentalId: rental.id,
    actionType: 'subscription_ended_by_stripe',
    title: 'monthly billing was ended by Stripe',
    message: `Stripe ended monthly billing for this rental because ${why === 'payment_disputed' ? 'a payment was disputed' : 'the payment kept failing'}. The rental is still open and nothing bills it now. What is unpaid stays owed. Contact the renter: they can set up billing again from their dashboard, or you can end the rental.`,
    dedupeKey: sub.id,
    metadata: { stripeSubscriptionId: sub.id, reason: why ?? sub.status, overdueInvoiceId: rental.overdueInvoiceId },
  });
}

/** A failed email is logged (and shows in the admin email log), not retried by Stripe. */
async function emailInvoice(inv: Stripe.Invoice, rental: Rental): Promise<void> {
  try {
    const renter = await renterOf(rental);
    const trailer = await storage.getTrailer(rental.trailerId);
    if (!trailer || !renter) {
      console.warn(`[webhook] invoice.finalized: no recipient for rental ${rental.id}; skipping email`);
      return;
    }
    await sendMonthlyInvoiceEmail({
      rentalId: rental.id,
      ...renter,
      ...trailerFields(trailer),
      amount: inv.amount_due,
      monthlyRate: rental.monthlyRate,
      servicePlanMonthly: rental.servicePlanMonthly,
      invoiceUrl: inv.hosted_invoice_url ?? null,
      billingPeriod: billingPeriodOf(inv),
      renewalTermsVersion: rental.renewalTermsVersion,
    });
  } catch (emailErr) {
    console.error('[webhook] Failed to send invoice finalized email:', emailErr);
  }
}
