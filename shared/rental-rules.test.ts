// npx tsx --test shared/rental-rules.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Rental } from "./schema";
import { agreementPaymentRows, agreementPaymentTerms, firstPaymentTerms, monthlyTotalCents, reservedUntilFrom } from "./pricing";
import { rentalReasons } from "./rental-queue";
import {
  awaitingPickup, beforePickup, canBeSigned, canReserve, doubleBookings, holdHasLapsed, reserveReminderDue, reserveState, statusMoves, monthlyRevenueCents, owesFirstPayment, hasPendingPrice, holdReason, isListable, neverPickedUp, pickupUnrecorded, raisesPrice, rateNeedsReason, renterMayOpen, returnScan, startedByPickup,
  termsEffect, termsToSign, trailerIsOut,
} from "./rental-rules";

const NOW = new Date("2026-12-22T12:00:00Z");
const daysFromNow = (n: number) => new Date(NOW.getTime() + n * 24 * 60 * 60 * 1000);

function rental(over: Partial<Rental>): Rental {
  return {
    status: "pending_agreement", createdAt: daysFromNow(-3), agreementSentAt: null, agreementSignedAt: null, agreementResignRequestedAt: null,
    startDate: null, endDate: null, pickupConfirmedAt: null, returnConfirmedAt: null, cancelledAt: null,
    returnReportedAt: null, noticeGivenAt: null, subscriptionCancelRequestedAt: null, cancelWhenBillingEnds: false, firstPaymentAt: null,
    trailerSwappedAt: null, pickedUpAt: null, cancelRequestedAt: null, paymentOverdueSince: null,
    reserveFeeAmount: null, reservePaidAt: null, reservedUntil: null, reserveReminderSentAt: null, reserveLapsedAt: null, pendingMonthlyRate: null, pendingServicePlanMonthly: null,
    depositPaid: false, depositSettledAt: null, stripeSubscriptionId: null, subscriptionEndsAt: null,
    ...over,
  } as Rental;
}
// Picked up ten days ago and moved to another trailer since, so nothing about it waits.
const active = (over: Partial<Rental> = {}) => rental({ status: "active", depositPaid: true, stripeSubscriptionId: "sub_test", startDate: daysFromNow(-10), pickedUpAt: daysFromNow(-10), ...over });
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
  assert.deepEqual(reasons(rental({ agreementSentAt: NOW })), ["unsigned"]);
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
  const waiting = active({ startDate: null, pickedUpAt: null, stripeSubscriptionId: null, firstPaymentAt: NOW });
  assert.deepEqual(reasons(waiting), ["pickup"]);
  assert.equal(awaitingPickup(waiting), true);
  assert.equal(awaitingPickup({ ...waiting, depositPaid: false }), false, "not paid");
  assert.equal(awaitingPickup({ ...waiting, status: "active_in_use" }), false);
  assert.equal(awaitingPickup(active()), false, "a swapped trailer is not a first pickup");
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

test("once a trailer was picked up the rental stays picked up, whatever happens to the pickup time", () => {
  const unused = active({ pickedUpAt: null, startDate: null });
  assert.equal(neverPickedUp(unused), true);
  assert.equal(neverPickedUp({ ...unused, pickupConfirmedAt: NOW }), false);
  assert.equal(neverPickedUp({ ...unused, status: "active_in_use" }), false, "set by hand");
  assert.equal(neverPickedUp(active({ pickupConfirmedAt: null, trailerSwappedAt: NOW })), false, "swapped after a pickup");
  assert.equal(neverPickedUp({ ...unused, trailerSwappedAt: NOW }), true, "swapped before any pickup");
  assert.equal(beforePickup(unused), true);
  assert.equal(beforePickup(rental({ status: "pending_payment" })), true);
  assert.equal(beforePickup({ ...unused, status: "cancelled" }), false, "closed");
  assert.equal(beforePickup(active()), false);
});

test("a rental that never left the yard is cancelled, not completed or returned", () => {
  const unused = active({ pickedUpAt: null, startDate: null });
  assert.deepEqual(statusMoves(unused), ["active_in_use"]);
  assert.deepEqual(statusMoves(active()), ["active_in_use", "completed"]);
  assert.deepEqual(statusMoves(active({ status: "active_in_use" })), ["active", "completed"]);
  assert.equal(returnScan(true, unused), "refused");
});

test("a rental from before pickups were recorded counts as started, and somebody is asked", () => {
  const legacy = active({ pickedUpAt: null });
  assert.equal(pickupUnrecorded(legacy), true);
  assert.equal(neverPickedUp(legacy), false, "nothing is refunded by itself");
  assert.equal(beforePickup(legacy), false, "so the renter can give notice");
  assert.equal(awaitingPickup(legacy), false);
  assert.deepEqual(statusMoves(legacy), ["active_in_use", "completed"]);
  assert.deepEqual(reasons(legacy), ["pickup_unrecorded"]);
  assert.equal(neverPickedUp({ ...legacy, status: "cancelled" }), false, "also once it is closed");
  // Either answer settles it.
  assert.equal(pickupUnrecorded({ ...legacy, status: "active_in_use", pickupConfirmedAt: NOW, pickedUpAt: NOW }), false);
  assert.equal(neverPickedUp({ ...legacy, startDate: null }), true);
  // A date from before the first payment says nothing about a pickup.
  assert.equal(neverPickedUp({ ...legacy, depositPaid: false }), true);
  assert.equal(pickupUnrecorded({ ...legacy, depositPaid: false }), false);
});

test("taking a pickup back takes back only the date it set, with or without a subscription", () => {
  assert.equal(startedByPickup({ startDate: NOW, pickupConfirmedAt: new Date(NOW) }), true);
  assert.equal(startedByPickup({ startDate: daysFromNow(-13), pickupConfirmedAt: NOW }), false, "it ran from the payment");
  assert.equal(startedByPickup({ startDate: daysFromNow(-13), pickupConfirmedAt: null }), false);
});

test("a reserve fee to give back stays on the list until it went back", () => {
  assert.deepEqual(reasons(rental({ status: "cancelled", reserveFeeAmount: 10000, reserveFeeRefundDueAt: NOW })), ["reserve_fee_refund"]);
  assert.deepEqual(reasons(rental({ status: "cancelled", depositPaid: true, depositSettledAt: NOW, reserveFeeAmount: 10000, reserveFeeRefundDueAt: NOW })), ["reserve_fee_refund"]);
  assert.deepEqual(reasons(rental({ status: "cancelled", reserveFeeAmount: 10000 })), []);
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
  assert.equal(canReserve(rental({ status: "pending_payment", reserveFeeAmount: 10000, reservePaidAt: NOW })), false);
  assert.equal(canReserve(rental({ status: "pending_payment", reservePaidAt: NOW })), false, "not again after the fee was refunded");
  assert.equal(canReserve(rental({ status: "pending_agreement" })), false);
  assert.equal(canReserve(active({ depositPaid: false })), false);
});

const HOUR = 60 * 60 * 1000;
const reservedAt = (hoursAgo: number, over: Partial<Rental> = {}) => {
  const paidAt = new Date(NOW.getTime() - hoursAgo * HOUR);
  return rental({ status: "pending_payment", reserveFeeAmount: 10000, reservePaidAt: paidAt, reservedUntil: reservedUntilFrom(paidAt), ...over });
};

test("a hold lasts 48 hours to the minute and then lapses", () => {
  assert.equal(reserveState(reservedAt(47 + 59 / 60), NOW), "held");
  assert.equal(holdHasLapsed(reservedAt(47 + 59 / 60), NOW), false);
  assert.equal(reserveState(reservedAt(48), NOW), "ended");
  assert.equal(holdHasLapsed(reservedAt(48), NOW), true);
  assert.equal(holdHasLapsed(reservedAt(72, { reservedUntil: daysFromNow(1) }), NOW), false, "extended");
});

test("only an unpaid rental that could be paid lapses", () => {
  assert.equal(reserveState(reservedAt(72, { status: "active", depositPaid: true }), NOW), "credited");
  assert.equal(holdHasLapsed(reservedAt(72, { status: "active", depositPaid: true }), NOW), false, "paid");
  assert.equal(holdHasLapsed(reservedAt(72, { status: "active" }), NOW), false, "an admin activated it unpaid");
  assert.equal(holdHasLapsed(reservedAt(72, { status: "pending_agreement" }), NOW), false, "waiting to sign terms we changed");
  assert.equal(holdHasLapsed(reservedAt(72, { reservedUntil: null }), NOW), false, "its first payment was refunded by hand");
  assert.equal(holdHasLapsed(rental({ status: "pending_payment" }), NOW), false, "never reserved");
  assert.equal(reserveState(reservedAt(72, { status: "cancelled", reserveLapsedAt: NOW }), NOW), "lapsed");
});

test("the reminder is due once, in the last 12 hours", () => {
  assert.equal(reserveReminderDue(reservedAt(35), NOW), false);
  assert.equal(reserveReminderDue(reservedAt(36), NOW), true);
  assert.equal(reserveReminderDue(reservedAt(40, { reserveReminderSentAt: NOW }), NOW), false, "sent");
  assert.equal(reserveReminderDue(reservedAt(48), NOW), false, "over");
});

test("a reservation and a request to cancel are on the list", () => {
  assert.deepEqual(reasons(reservedAt(1)), ["reserved"]);
  assert.deepEqual(reasons(reservedAt(49)), ["reserve_ended"]);
  assert.deepEqual(reasons(rental({ status: "pending_payment" })), ["unpaid"]);
  assert.deepEqual(reasons(active({ startDate: null, pickedUpAt: null, stripeSubscriptionId: null, cancelRequestedAt: NOW })), ["cancel_requested", "pickup"]);
  assert.deepEqual(reasons(rental({ status: "cancelled", cancelRequestedAt: NOW })), []);
});
