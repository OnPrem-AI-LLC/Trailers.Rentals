/**
 * The automatic-renewal terms a renter agrees to before monthly billing
 * starts. One copy, shown next to the consent checkbox on the deposit
 * payment page and in the dashboard, echoed on the Stripe Checkout page and
 * in the confirmation emails, and recorded by version against the rental as
 * proof of consent. Change the wording and bump the version together: the
 * version is what gets stored.
 */
export const RENEWAL_TERMS_VERSION = "2026-12-23";

/**
 * The cancellation policy, reconciled with the signed rental agreement
 * (month-to-month, 30 days written notice to terminate). An online request is
 * immediate and binding; billing stops at the later of the current period end
 * and 30 days from the request. Used verbatim in the dashboard and emails.
 */
export const CANCELLATION_POLICY =
  "Cancel any time from your dashboard. Monthly rent stops after the later of the end of " +
  "the current billing month and 30 days from your request; the trailer must be returned " +
  "by that date under your rental agreement. A monthly renewal that falls within those " +
  "30 days is billed in full and is not prorated. Amounts owed under the agreement, such as " +
  "late fees or damage, may still apply. Your security deposit is " +
  "handled as described in your rental agreement.";

/** Days of notice the agreement requires; the server uses the same number. */
export const CANCELLATION_NOTICE_DAYS = 30;

// ── When the monthly subscription first charges ────────────────────────────

/**
 * Days covered by the first payment, counted from the pickup (rentals.start_date).
 * server/rental-service.ts pickupChange() is the one place that sets that date.
 */
export const FIRST_PERIOD_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The rule in a sentence, wherever a page, email or answer states it. */
export const FIRST_PERIOD_RULE = `Your first payment covers the first ${FIRST_PERIOD_DAYS} days, counted from the day you pick up the trailer. Monthly billing starts ${FIRST_PERIOD_DAYS} days after pickup.`;

/** When 30 days' notice runs out. */
export function noticeEndsAt(givenAt: Date | string): Date {
  return new Date(new Date(givenAt).getTime() + CANCELLATION_NOTICE_DAYS * DAY_MS);
}

/** When the first payment runs out and the first monthly charge falls due. */
export function firstRenewalAt(startDate: Date | string): Date {
  return new Date(new Date(startDate).getTime() + FIRST_PERIOD_DAYS * DAY_MS);
}

/**
 * The trial end for a subscription created through the API: the end of the
 * period already paid for, or null (bill now) once that has passed. Depends
 * on the start date alone while it is in the future, so concurrent callers
 * send Stripe identical parameters.
 */
export function subscriptionTrialEnd(startDate: Date | string | null | undefined, now: Date = new Date()): Date | null {
  if (!startDate) return null;
  const end = firstRenewalAt(startDate);
  // An hour of margin: Stripe rejects a trial_end that is not in the future.
  return end.getTime() > now.getTime() + 60 * 60 * 1000 ? end : null;
}

export type CheckoutTrial =
  | { kind: "until"; firstChargeAt: Date }
  | { kind: "days"; days: number; firstChargeAt: Date }
  | { kind: "none" };

/**
 * The same for Stripe Checkout, which refuses a trial_end less than 48 hours
 * away. Inside that window the trial is whole days, rounded up: the renter
 * may get part of a day free but is never charged twice for one day.
 */
export function checkoutTrial(startDate: Date | string | null | undefined, now: Date = new Date()): CheckoutTrial {
  if (!startDate) return { kind: "none" };
  const end = firstRenewalAt(startDate);
  const left = end.getTime() - now.getTime();
  if (left <= 0) return { kind: "none" };
  if (left > 49 * 60 * 60 * 1000) return { kind: "until", firstChargeAt: end };
  const days = Math.ceil(left / DAY_MS);
  return { kind: "days", days, firstChargeAt: new Date(now.getTime() + days * DAY_MS) };
}

/** The same day next month, or its last day when it is shorter, as Stripe counts from the billing day. */
function nextBillingDate(from: Date, billingDay: number): Date {
  const next = new Date(from);
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(billingDay, lastDay));
  return next;
}

/**
 * The end of the last month billed when notice runs out after `periodEnd`: the
 * renewals that fall within the notice are billed in full, not prorated.
 * `anchorDay` is the day of the month billing was set to, which a short month
 * hides (billing on the 31st renews on February 28, then on March 31).
 */
export function lastBilledMonthEnd(periodEnd: Date, noticeEnd: Date, anchorDay?: number): Date {
  const day = Math.max(periodEnd.getUTCDate(), anchorDay ?? 0);
  // Only a period that ends on the last day of its month can hide a later billing day.
  const isLastDay = new Date(periodEnd.getTime() + DAY_MS).getUTCDate() === 1;
  const billingDay = isLastDay ? day : periodEnd.getUTCDate();
  let end = periodEnd;
  while (end < noticeEnd) end = nextBillingDate(end, billingDay);
  return end;
}

export function formatMonthly(monthlyRateCents: number): string {
  return `$${(monthlyRateCents / 100).toLocaleString("en-US")}`;
}

// With a Service Plan the renewal amount is rent plus the plan, and the terms
// say so, since the consent must name the amount that is actually billed.
export function renewalTerms(monthlyRateCents: number, servicePlanCents = 0): string {
  const total = formatMonthly(monthlyRateCents + servicePlanCents);
  const breakdown = servicePlanCents > 0
    ? ` (${formatMonthly(monthlyRateCents)} rent plus ${formatMonthly(servicePlanCents)} Service Plan)`
    : "";
  return (
    `${FIRST_PERIOD_RULE} It renews ` +
    `automatically on the same day each month at ${total}${breakdown} ` +
    `until you cancel. ${CANCELLATION_POLICY}`
  );
}

/** The short form for a button's neighbourhood and for Stripe's submit text. */
export function renewalSummary(monthlyRateCents: number, servicePlanCents = 0): string {
  const total = formatMonthly(monthlyRateCents + servicePlanCents);
  const note = servicePlanCents > 0 ? " (rent plus Service Plan)" : "";
  return `Renews monthly at ${total}${note} until cancelled. Cancel any time from your dashboard; 30 days notice applies.`;
}
