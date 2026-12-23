// Pricing and plan terms, shared by the public site, the application form,
// the rental agreement, Stripe billing and every email, so no page can quote a
// number another page disagrees with.
//
// Prices are per unit in the database (trailers.price_monthly, cents) and are
// edited in the admin inventory form. LIST_PRICE_CENTS is the list price per
// trailer type: what the startup data fixes set units to, and what static copy
// (FAQ, services page, outreach) quotes. Pages that have live inventory derive
// the rates from it with listedRates() so they can never contradict the cards.
// Keep the two in step: reprice via a data fix, not only in the admin form.
// The Service Plan is priced here only.

import { FIRST_PERIOD_DAYS } from "./renewal";

export const LIST_PRICE_CENTS = {
  reefer: 179000, // $1,790/month, reefer engine hours included (Nov 2026)
  dry_van: 139000, // $1,390/month (Nov 2026)
} as const;

export type RentableType = keyof typeof LIST_PRICE_CENTS;

// How copy names each type when it quotes the rate, in display order.
export const RATE_LABELS: { type: RentableType; plural: string; singular: string }[] = [
  { type: "reefer", plural: "Reefers", singular: "Reefer" },
  { type: "dry_van", plural: "Dry vans", singular: "Dry van" },
];

export interface ListedRate {
  type: RentableType;
  plural: string;
  singular: string;
  cents: number;
}

/**
 * The rate each trailer type rents for, read from listed inventory: a type is
 * included only when it has listed units and they all share one price, so a
 * headline never quotes a number some card disagrees with. Empty when nothing
 * is listed (or prices are mixed), and callers fall back to generic copy.
 */
export function listedRates(units: { type: string; priceMonthly: number }[]): ListedRate[] {
  const out: ListedRate[] = [];
  for (const label of RATE_LABELS) {
    const ofType = units.filter((u) => u.type === label.type);
    if (!ofType.length) continue;
    const first = ofType[0].priceMonthly;
    if (ofType.every((u) => u.priceMonthly === first)) out.push({ ...label, cents: first });
  }
  return out;
}

/**
 * "Reefers $1,790 a month, dry vans $1,390" for prose, or null when no rate
 * can be quoted. By default the unit follows the first price only and the
 * second is read in the same unit; `each` puts it on every price ("reefers
 * $1,790/month and dry vans $1,390/month" with unit "/month", joiner " and ").
 * The phrase starts with a capital for a sentence start; `lower` for mid-sentence.
 */
export function ratesPhrase(
  rates: ListedRate[],
  opts: { unit?: string; each?: boolean; joiner?: string; lower?: boolean } = {},
): string | null {
  if (!rates.length) return null;
  const { unit = " a month", each = false, joiner = ", ", lower = false } = opts;
  return rates
    .map((r, i) => `${i === 0 && !lower ? r.plural : r.plural.toLowerCase()} ${formatCents(r.cents)}${i === 0 || each ? unit : ""}`)
    .join(joiner);
}

// Every refrigerated trailer in the fleet runs this reefer unit.
export const REEFER_UNIT = "Thermo King Precedent";
export const REEFER_UNIT_NOTE = "Thermo King's current trailer platform, EPA Tier 4 Final.";

// The optional maintenance add-on: chosen on the application, carried on the
// rental as service_plan_monthly (cents) and billed with the rent.
export const SERVICE_PLAN = {
  name: "Service Plan",
  monthlyCents: 25000, // $250/month
  covers: ["Tires", "Brakes", "Engine oil changes on reefers"],
  // Where the plan stops, stated wherever it is offered.
  scope:
    "Regular maintenance for normal wear. Damage from accidents, road hazards or misuse is repaired at the renter's cost, as under any rental.",
} as const;

/**
 * What the plan covers on this type of trailer, as a phrase for mid-sentence.
 * Only a reefer has an engine. Without a type (copy for both), it says so.
 */
export function servicePlanWork(type?: string | null): string {
  if (!type) return "tires and brakes, plus engine oil changes on reefers";
  return type === "reefer" ? "tires, brakes and reefer engine oil changes" : "tires and brakes";
}

/** The same as one line for cards, rows and emails. */
export function servicePlanSummary(type?: string | null): string {
  const work = servicePlanWork(type);
  return `${work.charAt(0).toUpperCase()}${work.slice(1)}.`;
}

// What the flat rate covers, in the order the site lists it.
export const RATE_INCLUDES = [
  "Reefer engine hours: no hour allowance, no meter charge",
  "Unlimited miles",
  "Month to month, 30 days' notice to end",
  "No fleet minimum. One truck is enough",
  "Application typically answered within 24 hours, no fee",
] as const;

// What never shows up on the invoice.
export const NEVER_BILLED = [
  "Mileage charges",
  "Reefer engine-hour charges",
  "Setup, origination or admin fees",
  "Fuel surcharges",
  "A multi-year commitment",
] as const;

// The whole list of what a renter still pays, so "no surprise fees" is a
// promise and not a slogan. Mirrors the rental agreement. A page about dry
// vans leaves the fuel out: there is nothing on one that burns any.
export function renterPays(type?: string | null): string {
  const yours = !type || type === "reefer" ? "Reefer fuel, your own insurance" : "Your own insurance";
  return `${yours}, damage beyond normal wear, and a 5% late fee on a payment more than 10 days late. That is the whole list.`;
}

/** The agreement's late fee, word for word. */
export const LATE_FEE_RULE = "Payments 10+ days late are subject to a 5% late fee.";

export interface PricedRental {
  monthlyRate: number;
  servicePlanMonthly?: number | null;
  /** A reserve fee already paid; it comes off the first payment. */
  reserveFeeAmount?: number | null;
}

export function servicePlanCents(r: PricedRental): number {
  return Math.max(0, r.servicePlanMonthly ?? 0);
}

/** Rent plus the Service Plan: what the monthly subscription bills. */
export function monthlyTotalCents(r: PricedRental): number {
  return r.monthlyRate + servicePlanCents(r);
}

// ── The first payment ──────────────────────────────────────────────────────
// Due before pickup: the first month's rent, a refundable security deposit of
// one month's rent, and the first month of the Service Plan when taken. It
// covers the first FIRST_PERIOD_DAYS days from pickup (shared/renewal.ts); the monthly
// subscription bills from then on. Every page, email, agreement and Stripe
// description takes its lines from here.

export interface FirstPaymentBreakdown {
  rentCents: number;
  /** The part that is refundable once the trailer has been picked up. */
  depositCents: number;
  planCents: number;
  totalCents: number;
}

export function firstPaymentBreakdown(r: PricedRental): FirstPaymentBreakdown {
  const rentCents = r.monthlyRate;
  const depositCents = r.monthlyRate;
  const planCents = servicePlanCents(r);
  return { rentCents, depositCents, planCents, totalCents: rentCents + depositCents + planCents };
}

export function firstPaymentCents(r: PricedRental): number {
  return firstPaymentBreakdown(r).totalCents;
}

// ── The reserve fee ────────────────────────────────────────────────────────
// Instead of the whole first payment, a renter who has signed can pay this to
// hold the trailer for a short time. It is part of the first payment, paid
// early. It is what the yard keeps when the renter then cancels, or does not
// pay the rest in time: then the hold lapses and the rental is cancelled.

export const RESERVE_FEE_CENTS = 10000;
/** From the moment the fee is paid. */
export const RESERVE_HOLD_HOURS = 48;
/** The renter is reminded this long before the hold ends. */
export const RESERVE_REMINDER_HOURS = 12;
export const RESERVE_HOLD_DAYS = RESERVE_HOLD_HOURS / 24;

/** What a reserve fee takes off the first payment. */
export function reserveCreditCents(r: PricedRental): number {
  return Math.min(Math.max(0, r.reserveFeeAmount ?? 0), firstPaymentCents(r));
}

/** What the renter still has to pay to start the rental. */
export function firstPaymentDueCents(r: PricedRental): number {
  return firstPaymentCents(r) - reserveCreditCents(r);
}

export const RESERVE_CREDIT_LABEL = "Less reserve fee paid";

export const reservedUntilFrom = (paidAt: Date) => new Date(paidAt.getTime() + RESERVE_HOLD_HOURS * 60 * 60 * 1000);

export interface FirstPaymentLine {
  key: "rent" | "deposit" | "plan";
  label: string;
  cents: number;
}

export function firstPaymentLines(r: PricedRental): FirstPaymentLine[] {
  const b = firstPaymentBreakdown(r);
  const lines: FirstPaymentLine[] = [
    { key: "rent", label: "First month's rent", cents: b.rentCents },
    { key: "deposit", label: "Refundable security deposit (one month)", cents: b.depositCents },
  ];
  if (b.planCents > 0) lines.push({ key: "plan", label: `${SERVICE_PLAN.name}, first month`, cents: b.planCents });
  return lines;
}

/**
 * One line for Stripe. A PaymentIntent has no line items, so its description
 * is the only place the receipt can show the breakdown.
 */
export function firstPaymentDescription(r: PricedRental, trailerName: string): string {
  const parts = firstPaymentLines(r).map((l) => `${l.label} ${formatCents(l.cents)}`);
  const credit = reserveCreditCents(r);
  return `First payment, ${trailerName}: ${parts.join(" + ")}${credit > 0 ? `, ${RESERVE_CREDIT_LABEL.toLowerCase()} -${formatCents(credit)}` : ""} = ${formatCents(firstPaymentDueCents(r))}`;
}

/** What comes back, and when. For pages and emails. */
const AFTER_PICKUP = "After pickup, only the security deposit is refundable, on return of the trailer in satisfactory condition.";
export const REFUND_RULE =
  `Cancel before pickup and everything you paid is refunded: first month's rent, deposit and any ${SERVICE_PLAN.name}. ${AFTER_PICKUP}`;

/** The same for this rental: a reserve fee it was started with stays with the yard. */
export function refundRule(r: Pick<PricedRental, "reserveFeeAmount">): string {
  return r.reserveFeeAmount
    ? `Cancel before pickup and everything you paid is refunded except the ${formatCents(r.reserveFeeAmount)} reserve fee. ${AFTER_PICKUP}`
    : REFUND_RULE;
}

/** The two ways to start, for pages and emails before the first payment. */
export const RESERVE_RULE =
  `After signing you either pay in full or reserve the trailer for ${RESERVE_HOLD_DAYS} days for ${formatCents(RESERVE_FEE_CENTS)}. The ${formatCents(RESERVE_FEE_CENTS)} is taken off your first payment when you pay the rest within ${RESERVE_HOLD_HOURS} hours. If you do not, the rental is cancelled and the trailer is released. The reserve fee is not refunded.`;

/** The same two rules in the agreement's words (shared/agreement.ts). */
export const RESERVE_CLAUSE =
  `Instead of the whole first payment, Lessee may pay a reserve fee of ${formatCents(RESERVE_FEE_CENTS)}, which holds the equipment for ${RESERVE_HOLD_HOURS} hours from the moment it is paid and is applied to the first payment. If the rest of the first payment is not paid within that time, the hold ends, this rental is cancelled and the equipment may be rented to others. The reserve fee is the charge for holding the equipment and is not refundable.`;
export const REFUND_CLAUSE =
  `If Lessee cancels before pickup, Lessor refunds everything Lessee has paid (first month's rent, security deposit and any ${SERVICE_PLAN.name} fee), except a reserve fee. After pickup, only the security deposit is refundable, on return of the equipment in satisfactory condition.`;

/** The payment clause of the rental agreement, for the signing page and the signed copy. */
export function firstPaymentTerms(r: PricedRental): string {
  const b = firstPaymentBreakdown(r);
  const rentAndDeposit = `the first month's rent of ${formatCents(b.rentCents)}${b.planCents > 0 ? "," : " and"} a refundable security deposit of ${formatCents(b.depositCents)} (one month's rent)`;
  const plan = b.planCents > 0 ? ` and the first month of the ${SERVICE_PLAN.name}, ${formatCents(b.planCents)}` : "";
  return (
    `Due before pickup: ${rentAndDeposit}${plan}, for a total of ${formatCents(b.totalCents)}. ` +
    `Monthly billing of ${formatCents(monthlyTotalCents(r))} starts ${FIRST_PERIOD_DAYS} days after pickup and repeats on the same day each month.`
  );
}

/** A rental as its agreement prices it. Once the first payment is in, a changed agreement asks for no new one. */
export interface AgreementPricing extends PricedRental {
  depositPaid: boolean;
  /** What was collected as deposit; null when it was not recorded. */
  depositAmount?: number | null;
}

export function agreementPaymentRows(r: AgreementPricing): { label: string; value: string }[] {
  if (!r.depositPaid) {
    return [
      ...firstPaymentLines(r).map((l) => ({ label: l.label, value: formatCents(l.cents) })),
      ...(reserveCreditCents(r) > 0 ? [{ label: RESERVE_CREDIT_LABEL, value: `-${formatCents(reserveCreditCents(r))}` }] : []),
      { label: "Total due before pickup", value: formatCents(firstPaymentDueCents(r)) },
    ];
  }
  return [
    { label: "First payment", value: "Already received; nothing is due on signing" },
    { label: "Refundable security deposit held", value: r.depositAmount != null ? formatCents(r.depositAmount) : "As stated in the earlier agreement" },
  ];
}

/** The payment clause: firstPaymentTerms, or the terms of a change to a rental that is already running. */
export function agreementPaymentTerms(r: AgreementPricing): string {
  if (!r.depositPaid) return firstPaymentTerms(r);
  const deposit = r.depositAmount != null
    ? `The refundable security deposit of ${formatCents(r.depositAmount)} already held does not change.`
    : "The refundable security deposit already held does not change and is as stated in the earlier agreement.";
  return (
    `The first payment has been received and nothing is due on signing. ${deposit} ` +
    `Monthly billing of ${formatCents(monthlyTotalCents(r))} applies from the next monthly billing date and renews automatically on the same day each month until cancelled. ` +
    `This agreement replaces the earlier one for this rental.`
  );
}

/** The rule in one sentence, for public copy that has no rental to price. */
export const FIRST_PAYMENT_RULE =
  "Due up front: the first month's rent plus a refundable security deposit of one month's rent.";

export function formatCents(cents: number): string {
  // Whole dollars stay short ($1,390); anything else keeps both digits ($1,390.50).
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}
