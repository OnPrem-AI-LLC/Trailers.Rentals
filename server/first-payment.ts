/**
 * The Stripe PaymentIntent behind a rental's first payment: opening one,
 * reading what it paid for, and closing it when it must not be paid any more.
 */

import type Stripe from "stripe";
import type { Rental } from "@shared/schema";
import { RESERVE_FEE_CENTS, RESERVE_HOLD_DAYS, firstPaymentBreakdown, firstPaymentDescription, firstPaymentDueCents, formatCents, reserveCreditCents } from "@shared/pricing";

const PAYABLE_STATUSES: Stripe.PaymentIntent.Status[] = ["requires_payment_method", "requires_confirmation", "requires_action"];

function isMissing(err: unknown): boolean {
  return (err as { code?: string }).code === "resource_missing";
}

export async function findIntent(stripe: Stripe, id: string | null | undefined): Promise<Stripe.PaymentIntent | null> {
  if (!id) return null;
  try {
    return await stripe.paymentIntents.retrieve(id, { expand: ["latest_charge"] });
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

export function isFirstPaymentFor(intent: Stripe.PaymentIntent, rentalId: string): boolean {
  return intent.metadata?.type === "deposit" && intent.metadata?.rentalId === rentalId;
}

export function isReserveFeeFor(intent: Stripe.PaymentIntent, rentalId: string): boolean {
  return intent.metadata?.type === "reserve" && intent.metadata?.rentalId === rentalId;
}

/** The money went back in full, so the payment no longer counts. */
export function isRefunded(intent: Stripe.PaymentIntent): boolean {
  const charge = intent.latest_charge;
  return !!charge && typeof charge !== "string" && charge.refunded;
}

/** What the renter is asked to pay for. Written on the intent and compared with the rental when the money arrives. */
function termsMetadata(rental: Rental): Record<string, string> {
  const b = firstPaymentBreakdown(rental);
  return {
    trailerId: rental.trailerId,
    rentCents: String(b.rentCents),
    depositCents: String(b.depositCents),
    planCents: String(b.planCents),
    creditCents: String(reserveCreditCents(rental)), // a reserve fee paid earlier, not in this payment
  };
}

export interface PaymentProblem {
  kind: "refunded" | "partly_refunded" | "wrong_amount" | "other_terms";
  /** For the admin; completes "The payment ...". */
  why: string;
}

/**
 * Why a succeeded payment cannot count as this rental's first payment, or null
 * when it can. Every path that records a Stripe payment asks this, with the
 * intent as Stripe has it now (findIntent): an event or a page can be old.
 */
export function paymentProblem(rental: Rental, intent: Stripe.PaymentIntent): PaymentProblem | null {
  if (isRefunded(intent)) return { kind: "refunded", why: "was refunded in full" };
  const charge = intent.latest_charge;
  if (charge && typeof charge !== "string" && charge.amount_refunded > 0) {
    return { kind: "partly_refunded", why: `was partly refunded: ${formatCents(charge.amount_refunded)} of ${formatCents(intent.amount_received)}` };
  }
  const due = firstPaymentDueCents(rental);
  if (intent.amount_received < due) {
    return { kind: "wrong_amount", why: `is ${formatCents(intent.amount_received)}, less than the ${formatCents(due)} due` };
  }
  // An intent opened before the breakdown existed carries only some of these.
  const differs = Object.entries(termsMetadata(rental)).some(([k, v]) => intent.metadata?.[k] !== undefined && intent.metadata[k] !== v);
  return differs ? { kind: "other_terms", why: "was made for an earlier trailer, rate or Service Plan" } : null;
}

/**
 * Make an intent unpayable. Returns null once it is closed or was refunded in
 * full, or the intent itself when the money is already in ("succeeded") or on
 * its way ("processing"), which the caller must deal with instead.
 */
export async function closeIntent(stripe: Stripe, id: string | null | undefined): Promise<Stripe.PaymentIntent | null> {
  const intent = await findIntent(stripe, id);
  if (!intent || intent.status === "canceled" || isRefunded(intent)) return null;
  if (intent.status === "succeeded" || intent.status === "processing") return intent;
  try {
    await stripe.paymentIntents.cancel(intent.id);
    return null;
  } catch (err) {
    // The renter may have paid between the two calls.
    const again = await findIntent(stripe, intent.id);
    if (!again || again.status === "canceled") return null;
    if (again.status === "succeeded" || again.status === "processing") return again;
    throw err;
  }
}

/** Every first-payment intent Stripe has for this rental, not only the one on the row. */
export async function listFirstPayments(stripe: Stripe, rental: Rental): Promise<Stripe.PaymentIntent[]> {
  const found = new Map<string, Stripe.PaymentIntent>();
  if (rental.stripeCustomerId) {
    for await (const intent of stripe.paymentIntents.list({ customer: rental.stripeCustomerId, limit: 100, expand: ["data.latest_charge"] })) {
      if (isFirstPaymentFor(intent, rental.id)) found.set(intent.id, intent);
    }
  }
  const stored = rental.stripeDepositIntentId;
  if (stored && !found.has(stored)) {
    try {
      found.set(stored, await stripe.paymentIntents.retrieve(stored, { expand: ["latest_charge"] }));
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
  return Array.from(found.values());
}

/**
 * Close every payment page the renter may still have open for an unpaid rental.
 * Returns null when none can be paid any more, or the payment that is already
 * in or on its way, which the caller must stop for. One that was refunded in
 * full no longer counts.
 */
export async function closeOpenFirstPayments(stripe: Stripe, rental: Rental): Promise<Stripe.PaymentIntent | null> {
  const intents = (await listFirstPayments(stripe, rental)).filter((i) => i.status !== "canceled" && !isRefunded(i));
  const settled = intents.find((i) => i.status === "succeeded" || i.status === "processing");
  if (settled) return settled;
  for (const intent of intents) {
    const late = await closeIntent(stripe, intent.id);
    if (late) return late;
  }
  return null;
}

/** What finalizeDepositPayment needs to know about a payment Stripe confirmed. */
export function paymentFromIntent(intent: Stripe.PaymentIntent) {
  const deposit = Number(intent.metadata?.depositCents);
  const credit = Number(intent.metadata?.creditCents) || 0;
  return {
    paymentIntentId: intent.id,
    stripeCustomerId: typeof intent.customer === "string" ? intent.customer : intent.customer?.id,
    paymentMethodId: typeof intent.payment_method === "string" ? intent.payment_method : intent.payment_method?.id,
    // An intent opened before the breakdown existed does not say how much of
    // it is refundable. That stays unknown; the signed agreement decides.
    depositAmount: Number.isInteger(deposit) && deposit > 0 ? deposit : null,
    firstPaymentAmount: intent.amount_received + credit,
  };
}

export type OpenFirstPayment =
  | { state: "open"; intent: Stripe.PaymentIntent }
  | { state: "succeeded" | "processing"; intent: Stripe.PaymentIntent };

interface IntentTerms {
  customerId: string;
  amount: number;
  description: string;
  metadata: Record<string, string>;
  /** Save the card for the monthly subscription. */
  saveCard: boolean;
  /** Two quick requests get the same intent. Must name everything the parameters depend on. */
  key: (string | number)[];
}

/**
 * The intent the renter should pay: the open one when it still describes this
 * rental exactly, otherwise a new one after the old one is closed. A payment
 * that already succeeded or is processing is returned as such and never
 * replaced, so a renter cannot be charged twice. One that was refunded in full
 * is replaced.
 */
async function openIntent(stripe: Stripe, currentId: string | null, t: IntentTerms): Promise<OpenFirstPayment> {
  const existing = await findIntent(stripe, currentId);
  if (existing) {
    const current =
      PAYABLE_STATUSES.includes(existing.status) &&
      existing.amount === t.amount &&
      Object.entries(t.metadata).every(([k, v]) => existing.metadata?.[k] === v);
    if (current) return { state: "open", intent: existing };
    const settled = await closeIntent(stripe, existing.id);
    if (settled) return { state: settled.status === "succeeded" ? "succeeded" : "processing", intent: settled };
  }

  const create = (replaces: string) => stripe.paymentIntents.create(
    {
      amount: t.amount,
      currency: "usd",
      customer: t.customerId,
      description: t.description,
      metadata: t.metadata,
      ...(t.saveCard ? { setup_future_usage: "off_session" as const } : {}),
      // Cards only, like the subscription: a bank debit can take days to clear.
      payment_method_types: ["card"],
    },
    // The intent being replaced is part of the key: terms can change and change back.
    { idempotencyKey: [...t.key, t.customerId, replaces].join("_") },
  );
  const intent = await create(existing?.id ?? "none");
  // For a repeated key Stripe replays its first answer, even for an intent
  // that was cancelled since.
  const now = await findIntent(stripe, intent.id);
  return { state: "open", intent: now?.status === "canceled" ? await create(intent.id) : intent };
}

/** The first payment, less a reserve fee already paid. */
export function openFirstPayment(stripe: Stripe, rental: Rental, opts: { customerId: string; trailerName: string }): Promise<OpenFirstPayment> {
  const terms = termsMetadata(rental);
  return openIntent(stripe, rental.stripeDepositIntentId, {
    customerId: opts.customerId,
    amount: firstPaymentDueCents(rental),
    description: firstPaymentDescription(rental, opts.trailerName),
    // The webhook recognises the first payment by its type.
    metadata: { rentalId: rental.id, type: "deposit", companyId: rental.companyId, ...terms },
    saveCard: true,
    key: ["first_payment", rental.id, `v${rental.agreementVersion}`, rental.trailerId, terms.rentCents, terms.planCents, terms.creditCents],
  });
}

/** The reserve fee. The card is not kept: the renter has not agreed to monthly billing yet. */
export function openReserveFee(stripe: Stripe, rental: Rental, opts: { customerId: string; trailerName: string }): Promise<OpenFirstPayment> {
  return openIntent(stripe, rental.reserveIntentId, {
    customerId: opts.customerId,
    amount: RESERVE_FEE_CENTS,
    description: `Reserve fee, ${opts.trailerName}: holds the trailer for ${RESERVE_HOLD_DAYS} days and is applied to the first payment`,
    metadata: { rentalId: rental.id, type: "reserve", companyId: rental.companyId, trailerId: rental.trailerId },
    saveCard: false,
    key: ["reserve_fee", rental.id, rental.trailerId, RESERVE_FEE_CENTS],
  });
}
