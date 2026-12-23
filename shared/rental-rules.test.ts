// npx tsx --test shared/rental-rules.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Rental } from "./schema";
import { agreementPaymentRows, agreementPaymentTerms, firstPaymentTerms, monthlyTotalCents } from "./pricing";
import { rentalReasons } from "./rental-queue";
import {
  canBeSigned, canReserve, doubleBookings, monthlyRevenueCents, owesFirstPayment, hasPendingPrice, holdReason, isListable, neverPickedUp, raisesPrice, rateNeedsReason, renterMayOpen, returnScan,
  termsEffect, termsToSign, trailerIsOut,
} from "./rental-rules";

const NOW = new Date("2026-12-22T12:00:00Z");
const daysFromNow = (n: number) => new Date(NOW.getTime() + n * 24 * 60 * 60 * 1000);

function rental(over: Partial<Rental>): Rental {
  return {
    status: "pending_agreement", createdAt: daysFromNow(-3), agreementSentAt: null, agreementSignedAt: null, agreementResignRequestedAt: null,
    startDate: null, endDate: null, pickupConfirmedAt: null, returnConfirmedAt: null, cancelledAt: null,
    returnReportedAt: null, noticeGivenAt: null, subscriptionCancelRequestedAt: null, cancelWhenBillingEnds: false, firstPaymentAt: null,
    trailerSwappedAt: null, paymentOverdueSince: null, reserveFeeAmount: null, reservedUntil: null, pendingMonthlyRate: null, pendingServicePlanMonthly: null,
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

test("a renter's scan never closes a rental, whatever its state", () => {
  const states = ["pending_agreement", "pending_payment", "active", "active_in_use", "completed", "cancelled"].flatMap((status) =>
    [null, NOW].flatMap((pickupConfirmedAt) => [null, NOW].flatMap((returnReportedAt) => [null, NOW].map((returnConfirmedAt) =>
      rental({ status, pickupConfirmedAt, returnReportedAt, returnConfirmedAt })))));
  for (const r of states) assert.notEqual(returnScan(false, r), "confirm", JSON.stringify(r));

  const out = active({ status: "active_in_use", pickupConfirmedAt: NOW });
  assert.equal(returnScan(false, out), "report");
  assert.equal(returnScan(false, { ...out, returnReportedAt: NOW }), "already_reported");
  assert.equal(returnScan(true, out), "confirm");
  assert.equal(returnScan(true, { ...out, returnReportedAt: NOW }), "confirm");
  assert.equal(returnScan(true, { ...out, status: "cancelled" }), "confirm");
  assert.equal(returnScan(true, { ...out, status: "completed", returnConfirmedAt: NOW }), "already_confirmed");
  assert.equal(returnScan(true, rental({ status: "cancelled" })), "refused");
  assert.equal(returnScan(false, rental({ status: "pending_payment" })), "refused");
});

test("a reported return and a notice wait on the admin until the return is confirmed", () => {
  const out = active({ status: "active_in_use", pickupConfirmedAt: NOW });
  assert.deepEqual(reasons({ ...out, returnReportedAt: NOW }), ["return_reported"]);
  assert.deepEqual(reasons({ ...out, status: "completed", returnReportedAt: NOW, returnConfirmedAt: NOW, depositSettledAt: NOW }), []);
  assert.deepEqual(reasons(rental({ status: "cancelled", pickupConfirmedAt: NOW, returnReportedAt: NOW })), ["return_reported", "not_returned"]);
  assert.deepEqual(reasons({ ...out, subscriptionCancelRequestedAt: NOW, subscriptionEndsAt: daysFromNow(30) }), ["notice"]);
  assert.deepEqual(reasons({ ...out, subscriptionCancelRequestedAt: NOW, subscriptionEndsAt: daysFromNow(30), cancelWhenBillingEnds: true }), []);
  // Without monthly billing the 30 days are counted from the notice itself.
  assert.deepEqual(reasons({ ...out, stripeSubscriptionId: null, noticeGivenAt: daysFromNow(-20) }), ["notice", "ending", "no_billing"]);
});

test("billing is not missing before the pickup; the pickup is", () => {
  assert.deepEqual(reasons(active({ startDate: null, stripeSubscriptionId: null, firstPaymentAt: NOW })), ["pickup"]);
});

test("an open rental holds its trailer from creation to close", () => {
  const t = { status: "available" };
  assert.equal(isListable(t, undefined), true);
  for (const status of ["pending_agreement", "pending_payment", "active", "active_in_use"]) assert.equal(isListable(t, { status }), false, status);
  for (const status of ["completed", "cancelled"]) assert.equal(isListable(t, { status }), true, status);
  assert.equal(isListable({ status: "rented" }, undefined), false);
  assert.equal(isListable({ status: "maintenance" }, undefined), false);
  assert.equal(holdReason({ id: "aaaa-bbbb-12345678", status: "pending_agreement" }), "rental #12345678, pending agreement");
});

test("two open rentals on one trailer are found, so the index is not attempted", () => {
  assert.deepEqual(doubleBookings([{ id: "a", trailerId: "1" }, { id: "b", trailerId: "2" }]), []);
  assert.deepEqual(doubleBookings([{ id: "a", trailerId: "1" }, { id: "b", trailerId: "2" }, { id: "c", trailerId: "1" }]), [{ trailerId: "1", rentalIds: ["a", "c"] }]);
});

test("a higher price waits for the signature and billing ignores it; a lower one does not wait", () => {
  const now = { monthlyRate: 139000, servicePlanMonthly: 0 };
  assert.equal(raisesPrice(now, { monthlyRate: 150000, servicePlanMonthly: 0 }), true);
  assert.equal(raisesPrice(now, { monthlyRate: 139000, servicePlanMonthly: 25000 }), true);
  assert.equal(raisesPrice(now, { monthlyRate: 100000, servicePlanMonthly: 25000 }), true);
  assert.equal(raisesPrice(now, { monthlyRate: 120000, servicePlanMonthly: 0 }), false);
  assert.equal(raisesPrice(now, now), false);
  assert.equal(raisesPrice({ monthlyRate: 139000, servicePlanMonthly: 25000 }, now), false);

  const waiting = active({ ...now, pendingMonthlyRate: 150000, pendingServicePlanMonthly: 0 });
  assert.equal(hasPendingPrice(waiting), true);
  assert.equal(monthlyTotalCents(waiting), 139000);
  assert.equal(monthlyTotalCents(termsToSign(waiting)), 150000);
  assert.equal(hasPendingPrice(active(now)), false);
  assert.equal(monthlyTotalCents(termsToSign(active(now))), 139000);
});

test("before pickup everything goes back; a swapped trailer still counts as picked up", () => {
  assert.equal(neverPickedUp(active({ startDate: null })), true);
  assert.equal(neverPickedUp(active({ pickupConfirmedAt: NOW })), false);
  assert.equal(neverPickedUp(active({ pickupConfirmedAt: null, trailerSwappedAt: NOW })), false);
  assert.equal(neverPickedUp(active({ startDate: null, trailerSwappedAt: NOW })), true);
});

test("a renter opens their own signed agreements but no other internal document", () => {
  assert.equal(renterMayOpen({ isAdminOnly: false, type: "coi", rentalId: null }), true);
  assert.equal(renterMayOpen({ isAdminOnly: true, type: "agreement", rentalId: "r1" }), true);
  assert.equal(renterMayOpen({ isAdminOnly: true, type: "agreement", rentalId: null }), false);
  assert.equal(renterMayOpen({ isAdminOnly: true, type: "signature", rentalId: "r1" }), false);
  assert.equal(renterMayOpen({ isAdminOnly: true, type: "coi", rentalId: null }), false);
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

test("an unpaid invoice is on the list for open and closed rentals until it is cleared", () => {
  assert.ok(reasons(active({ paymentOverdueSince: NOW })).includes("payment_overdue"));
  assert.ok(reasons(active({ status: "completed", depositSettledAt: NOW, paymentOverdueSince: NOW })).includes("payment_overdue"));
  assert.ok(!reasons(active()).includes("payment_overdue"));
});

test("a rental activated without its first payment can still pay it, is on the list and earns nothing", () => {
  const unpaid = active({ depositPaid: false });
  assert.equal(owesFirstPayment(unpaid), true);
  assert.equal(owesFirstPayment(rental({ status: "pending_payment" })), true);
  assert.equal(owesFirstPayment(rental({ status: "pending_agreement" })), false);
  assert.equal(owesFirstPayment(active()), false);
  assert.equal(owesFirstPayment(active({ status: "cancelled", depositPaid: false })), false);
  assert.ok(reasons(unpaid).includes("active_unpaid"));
  assert.equal(monthlyRevenueCents([
    { status: "active_in_use", depositPaid: true, monthlyRate: 139000, servicePlanMonthly: 25000 },
    { status: "active", depositPaid: false, monthlyRate: 139000, servicePlanMonthly: 0 },
    { status: "completed", depositPaid: true, monthlyRate: 139000, servicePlanMonthly: 0 },
  ]), 164000);
});

test("a trailer can be reserved once, between signing and paying", () => {
  assert.equal(canReserve(rental({ status: "pending_payment" })), true);
  assert.equal(canReserve(rental({ status: "pending_payment", reserveFeeAmount: 10000 })), false);
  assert.equal(canReserve(rental({ status: "pending_agreement" })), false);
  assert.equal(canReserve(active({ depositPaid: false })), false);
});

test("a reserved rental is on the list only once its days have run out", () => {
  const r = (until: Date) => rental({ status: "pending_payment", reserveFeeAmount: 10000, reservedUntil: until });
  assert.deepEqual(reasons(r(daysFromNow(1))), []);
  assert.deepEqual(reasons(r(daysFromNow(-1))), ["reserve_ended"]);
  assert.deepEqual(reasons(rental({ status: "pending_payment" })), ["unpaid"]);
});
