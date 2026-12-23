// npx tsx --test shared/rental-rules.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Rental } from "./schema";
import { agreementPaymentRows, agreementPaymentTerms, firstPaymentTerms } from "./pricing";
import { rentalReasons } from "./rental-queue";
import { canBeSigned, rateNeedsReason, termsEffect, trailerIsOut } from "./rental-rules";

const NOW = new Date("2026-12-22T12:00:00Z");
const daysFromNow = (n: number) => new Date(NOW.getTime() + n * 24 * 60 * 60 * 1000);

function rental(over: Partial<Rental>): Rental {
  return {
    status: "pending_agreement", createdAt: daysFromNow(-3), agreementSentAt: null, agreementSignedAt: null, agreementResignRequestedAt: null,
    startDate: null, endDate: null, pickupConfirmedAt: null, returnConfirmedAt: null, cancelledAt: null,
    depositPaid: false, depositSettledAt: null, stripeSubscriptionId: null, subscriptionEndsAt: null,
    ...over,
  } as Rental;
}
const active = (over: Partial<Rental> = {}) => rental({ status: "active", depositPaid: true, stripeSubscriptionId: "sub_test", startDate: daysFromNow(-10), ...over });
const reasons = (r: Rental) => rentalReasons(r, NOW).map((x) => x.reason);

test("what a change of terms does depends on the stage", () => {
  assert.equal(termsEffect(rental({})), "save");
  assert.equal(termsEffect(rental({ agreementSentAt: NOW })), "resend");
  assert.equal(termsEffect(rental({ status: "pending_payment", agreementSentAt: NOW })), "void");
  assert.equal(termsEffect(active()), "amend");
  assert.equal(termsEffect(active({ status: "active_in_use" })), "amend");
  for (const status of ["completed", "cancelled"]) assert.equal(termsEffect(rental({ status })), "refused");
});

test("an active rental can be signed again only after its terms changed", () => {
  assert.equal(canBeSigned(rental({})), true);
  assert.equal(canBeSigned(rental({ status: "pending_payment" })), false);
  assert.equal(canBeSigned(active()), false);
  assert.equal(canBeSigned(active({ agreementResignRequestedAt: NOW })), true);
  assert.equal(canBeSigned(rental({ status: "cancelled", agreementResignRequestedAt: NOW })), false);
});

test("a rate off the list price needs a reason when the rate or the trailer changes", () => {
  const listPrice = 139000;
  assert.equal(rateNeedsReason({ rate: 130000, listPrice, rateChanged: true, trailerChanged: false }), true);
  assert.equal(rateNeedsReason({ rate: 179000, listPrice, rateChanged: false, trailerChanged: true }), true);
  assert.equal(rateNeedsReason({ rate: 130000, listPrice, rateChanged: false, trailerChanged: false }), false);
  assert.equal(rateNeedsReason({ rate: listPrice, listPrice, rateChanged: true, trailerChanged: true }), false);
});

test("a cancelled rental keeps its trailer out until the return", () => {
  assert.equal(trailerIsOut(active()), false);
  assert.equal(trailerIsOut(active({ status: "active_in_use" })), true);
  assert.equal(trailerIsOut(rental({ status: "cancelled", pickupConfirmedAt: NOW })), true);
  assert.equal(trailerIsOut(rental({ status: "cancelled", pickupConfirmedAt: NOW, returnConfirmedAt: NOW })), false);
  assert.equal(trailerIsOut(rental({ status: "completed", pickupConfirmedAt: NOW })), false);
});

test("the queue lists what waits, and nothing else", () => {
  assert.deepEqual(reasons(rental({})), ["agreement_not_sent"]);
  assert.deepEqual(reasons(rental({ agreementSentAt: NOW })), []);
  assert.deepEqual(reasons(rental({ status: "pending_payment" })), ["unpaid"]);
  assert.deepEqual(reasons(active()), []);
  assert.deepEqual(reasons(active({ endDate: daysFromNow(14) })), ["ending"]);
  assert.deepEqual(reasons(active({ endDate: daysFromNow(15) })), []);
  assert.deepEqual(reasons(active({ stripeSubscriptionId: null })), ["no_billing"]);
  assert.deepEqual(reasons(active({ stripeSubscriptionId: null, subscriptionEndsAt: daysFromNow(-2) })), ["ending"]);
  assert.deepEqual(reasons(active({ agreementResignRequestedAt: NOW })), ["resign"]);
  assert.deepEqual(reasons(rental({ status: "cancelled", depositPaid: true, pickupConfirmedAt: NOW })), ["not_returned", "deposit"]);
  assert.deepEqual(reasons(rental({ status: "completed", depositPaid: true, depositSettledAt: NOW })), []);
});

test("a changed agreement on a paid rental asks for no second first payment", () => {
  const paid = { monthlyRate: 150000, servicePlanMonthly: 25000, depositPaid: true, depositAmount: 139000 };
  const terms = agreementPaymentTerms(paid);
  assert.match(terms, /deposit of \$1,390 already held/);
  assert.match(terms, /Monthly billing of \$1,750/);
  assert.doesNotMatch(terms, /Due before pickup/);
  assert.equal(agreementPaymentRows(paid).at(-1)?.value, "$1,390");
  assert.match(agreementPaymentTerms({ ...paid, depositAmount: null }), /as stated in the earlier agreement/);
  assert.equal(agreementPaymentTerms({ ...paid, depositPaid: false }), firstPaymentTerms(paid));
});
