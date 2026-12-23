// npx tsx --test shared/pricing.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { RESERVE_FEE_CENTS, RESERVE_HOLD_HOURS, RESERVE_RULE, refundRule, agreementPaymentRows, firstPaymentBreakdown, firstPaymentCents, firstPaymentDescription, firstPaymentDueCents, firstPaymentLines, firstPaymentTerms, reservedUntilFrom } from "./pricing";
import { checkoutTrial, firstRenewalAt, lastBilledMonthEnd, noticeEndsAt, renewalTerms, subscriptionTrialEnd } from "./renewal";

const DAY = 24 * 60 * 60 * 1000;
const withPlan = { monthlyRate: 139000, servicePlanMonthly: 25000 };
const noPlan = { monthlyRate: 179000, servicePlanMonthly: 0 };

test("the first payment is rent + one month deposit + plan", () => {
  assert.deepEqual(firstPaymentBreakdown(withPlan), { rentCents: 139000, depositCents: 139000, planCents: 25000, totalCents: 303000 });
  assert.equal(firstPaymentCents(noPlan), 358000);
  assert.equal(firstPaymentCents({ monthlyRate: 179000, servicePlanMonthly: null }), 358000);
});

test("lines add up to the total and the plan line appears only when taken", () => {
  for (const r of [withPlan, noPlan]) {
    assert.equal(firstPaymentLines(r).reduce((n, l) => n + l.cents, 0), firstPaymentCents(r));
  }
  assert.deepEqual(firstPaymentLines(withPlan).map((l) => l.key), ["rent", "deposit", "plan"]);
  assert.deepEqual(firstPaymentLines(noPlan).map((l) => l.key), ["rent", "deposit"]);
});

test("any rate splits into the same parts, and a paid rental's agreement shows what was collected", () => {
  const odd = { monthlyRate: 152550, servicePlanMonthly: 25000 };
  const b = firstPaymentBreakdown(odd);
  assert.equal(b.rentCents + b.depositCents + b.planCents, firstPaymentCents(odd));
  assert.equal(b.depositCents, 152550);
  const rows = agreementPaymentRows({ ...odd, depositPaid: true, depositAmount: 139000 });
  assert.equal(rows.at(-1)?.value, "$1,390");
  assert.equal(agreementPaymentRows({ ...odd, depositPaid: false }).at(-1)?.value, "$3,301");
});

test("the Stripe description and agreement clause carry every amount", () => {
  assert.equal(
    firstPaymentDescription(withPlan, "2014 Wabash Dry Van"),
    "First payment, 2014 Wabash Dry Van: First month's rent $1,390 + Refundable security deposit (one month) $1,390 + Service Plan, first month $250 = $3,030",
  );
  assert.match(firstPaymentTerms(withPlan), /\$1,390 \(one month's rent\) and the first month of the Service Plan, \$250, for a total of \$3,030\. Monthly billing of \$1,640/);
  assert.match(firstPaymentTerms(noPlan), /rent of \$1,790 and a refundable security deposit of \$1,790 \(one month's rent\), for a total of \$3,580/);
});

test("API subscriptions start 30 days after the pickup, or now once that has passed", () => {
  const start = new Date("2026-12-22T15:00:00Z");
  assert.equal(firstRenewalAt(start).toISOString(), "2027-01-21T15:00:00.000Z");
  assert.equal(subscriptionTrialEnd(start, new Date(start.getTime() + 5 * DAY))?.toISOString(), "2027-01-21T15:00:00.000Z");
  assert.equal(subscriptionTrialEnd(start, new Date(start.getTime() + 31 * DAY)), null);
  assert.equal(subscriptionTrialEnd(null), null);
});

test("the agreement counts the 30 days from pickup and says so in every place", () => {
  assert.match(firstPaymentTerms(noPlan), /starts 30 days after pickup/);
  assert.match(renewalTerms(179000), /first 30 days, counted from the day you pick up the trailer\. Monthly billing starts 30 days after pickup\. It renews automatically/);
  assert.equal(noticeEndsAt("2026-12-22T15:00:00Z").toISOString(), "2027-01-21T15:00:00.000Z");
});

test("Checkout respects Stripe's 48-hour minimum without charging a covered day", () => {
  const start = new Date("2026-12-22T15:00:00Z");
  const end = firstRenewalAt(start).getTime();
  const at = (msLeft: number) => checkoutTrial(start, new Date(end - msLeft));
  assert.deepEqual(at(10 * DAY), { kind: "until", firstChargeAt: new Date(end) });
  for (const hours of [1, 23, 25, 47, 49]) {
    const t = at(hours * 60 * 60 * 1000);
    assert.equal(t.kind, "days");
    if (t.kind === "days") assert.ok(t.firstChargeAt.getTime() >= end, `${hours}h left`);
  }
  assert.deepEqual(at(0), { kind: "none" });
  assert.deepEqual(checkoutTrial(null), { kind: "none" });
});

test("a renewal inside the 30-day notice is billed to the end of its month, on Stripe's billing day", () => {
  const end = (period: string, notice: string, anchorDay?: number) => lastBilledMonthEnd(new Date(period), new Date(notice), anchorDay).toISOString();
  assert.equal(end("2027-01-30T15:00:00.000Z", "2027-02-02T10:00:00.000Z"), "2027-02-28T15:00:00.000Z");
  assert.equal(end("2027-05-10T15:00:00.000Z", "2027-05-13T10:00:00.000Z"), "2027-06-10T15:00:00.000Z");
  // Billing on the 31st: a short month ends early and the next one does not.
  assert.equal(end("2027-02-28T15:00:00.000Z", "2027-03-05T10:00:00.000Z", 31), "2027-03-31T15:00:00.000Z");
  assert.equal(end("2027-04-30T15:00:00.000Z", "2027-05-05T10:00:00.000Z", 30), "2027-05-30T15:00:00.000Z");
  // Two renewals can fall within 30 days in February.
  assert.equal(end("2027-02-01T15:00:00.000Z", "2027-03-02T10:00:00.000Z", 1), "2027-04-01T15:00:00.000Z");
  assert.equal(end("2026-12-15T15:00:00.000Z", "2026-12-20T10:00:00.000Z"), "2027-01-15T15:00:00.000Z");
});

test("the reserve fee is $100, holds two days and comes off the first payment without changing its parts", () => {
  const reserved = { ...withPlan, reserveFeeAmount: RESERVE_FEE_CENTS };
  assert.equal(RESERVE_FEE_CENTS, 10000);
  assert.equal(firstPaymentDueCents(withPlan), 303000);
  assert.equal(firstPaymentDueCents(reserved), 293000);
  assert.deepEqual(firstPaymentBreakdown(reserved), firstPaymentBreakdown(withPlan));
  assert.match(firstPaymentDescription(reserved, "Unit 1"), /, less reserve fee paid -\$100 = \$2,930$/);
  assert.deepEqual(agreementPaymentRows({ ...reserved, depositPaid: false }).slice(-2).map((r) => r.value), ["-$100", "$2,930"]);
  assert.equal(RESERVE_HOLD_HOURS, 48);
  assert.match(RESERVE_RULE, /either pay in full or reserve the trailer for 2 days for \$100.*within 48 hours.*not refunded/);
  assert.match(refundRule(reserved), /everything you paid is refunded except the \$100 reserve fee/);
  assert.match(refundRule(withPlan), /everything you paid is refunded: first month's rent, deposit and any Service Plan/);
  assert.equal(reservedUntilFrom(new Date("2026-12-22T15:00:00Z")).toISOString(), "2026-12-24T15:00:00.000Z");
});
