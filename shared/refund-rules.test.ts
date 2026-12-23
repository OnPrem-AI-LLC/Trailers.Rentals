// npx tsx --test shared/refund-rules.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Rental } from "./schema";
import { adjustmentStatus, disputeIsOver, disputeNeedsAnswer, firstPaymentPart, leftToRefund, refundDue, refundSentence, returnedCents, unpaidByRefund } from "./refund-rules";

const rental = (over: Partial<Rental> = {}) => ({
  status: "active", depositPaid: true, depositAmount: 139000, firstPaymentAmount: 303000,
  pickupConfirmedAt: null, returnConfirmedAt: null, startDate: null, pickedUpAt: null, ...over,
}) as Rental;
test("without a pickup on file a rental that started owes the deposit, and a full refund does not reopen it", () => {
  const legacy = rental({ startDate: new Date("2026-12-10T12:00:00Z") });
  assert.equal(refundDue({ ...legacy, status: "cancelled" }), 139000);
  assert.equal(unpaidByRefund(legacy, { amount: 303000 }, 303000), false);
});

const day = new Date("2026-12-22T12:00:00Z");
const pickedUp = { pickupConfirmedAt: day, pickedUpAt: day, startDate: day };
const returned = rental({ ...pickedUp, status: "completed", returnConfirmedAt: day });

test("only a refund within the deposit, after the rental is over, is the deposit", () => {
  assert.equal(firstPaymentPart(returned, 0, 139000), "deposit");
  assert.equal(firstPaymentPart(returned, 100000, 39000), "deposit");
  assert.equal(firstPaymentPart(returned, 100000, 39001), "first_payment");
  assert.equal(firstPaymentPart(rental({ ...pickedUp, status: "active_in_use" }), 0, 50000), "first_payment");
  assert.equal(firstPaymentPart(rental({ status: "cancelled" }), 0, 50000), "first_payment", "never picked up: all of it goes back");
  assert.equal(firstPaymentPart({ ...returned, depositAmount: null }, 0, 1), "first_payment", "the deposit was not recorded");
});

test("a full refund before pickup makes the rental unpaid, and nothing else does", () => {
  const charge = { amount: 303000 };
  assert.equal(unpaidByRefund(rental(), charge, 303000), true);
  assert.equal(unpaidByRefund(rental(), charge, 302999), false, "partial");
  assert.equal(unpaidByRefund(rental({ ...pickedUp, status: "active_in_use" }), charge, 303000), false, "picked up");
  assert.equal(unpaidByRefund(rental({ status: "active", startDate: day, pickedUpAt: day }), charge, 303000), false, "swapped after a pickup");
  assert.equal(unpaidByRefund(rental({ status: "cancelled" }), charge, 303000), false, "already closed");
  assert.equal(unpaidByRefund(rental({ status: "pending_payment", depositPaid: false }), charge, 303000), false, "done before");
});

test("what is due back is everything before pickup and the deposit after", () => {
  assert.equal(refundDue(rental({ status: "cancelled" })), 303000);
  assert.equal(refundDue(returned), 139000);
  assert.equal(refundDue(rental({ status: "cancelled", reserveFeeAmount: 10000 })), 293000, "the reserve fee is kept");
  assert.equal(refundDue({ ...returned, reserveFeeAmount: 10000 }), 139000);
  assert.equal(refundDue(rental({ status: "cancelled", firstPaymentAmount: null })), null, "nobody recorded it; Stripe is asked");
});

test("failed refunds and open or won disputes did not return money", () => {
  const row = (kind: string, status: string, amount = 100) => ({ kind, status, amount });
  assert.equal(returnedCents([row("refund", "succeeded"), row("refund", "pending"), row("refund", "failed"), row("refund", "canceled")]), 200);
  assert.equal(returnedCents([row("dispute", "needs_response"), row("dispute", "won"), row("dispute", "lost", 30)]), 30);
});

test("dispute states", () => {
  assert.deepEqual(["needs_response", "warning_needs_response", "under_review", "won"].map(disputeNeedsAnswer), [true, true, false, false]);
  assert.deepEqual(["won", "lost", "warning_closed", "under_review"].map(disputeIsOver), [true, true, true, false]);
  assert.equal(adjustmentStatus({ kind: "dispute", status: "needs_response" }), "answer needed");
  assert.equal(adjustmentStatus({ kind: "refund", status: "succeeded" }), "refunded");
});

test("money a lost dispute returned is not refunded again", () => {
  const row = (kind: string, status: string, amount: number) => ({ kind, status, amount });
  assert.equal(leftToRefund(278000, 0, []), 278000);
  assert.equal(leftToRefund(278000, 0, [row("dispute", "lost", 278000)]), 0);
  assert.equal(leftToRefund(278000, 0, [row("dispute", "won", 278000)]), 278000);
  assert.equal(leftToRefund(278000, 100000, [row("refund", "succeeded", 100000), row("dispute", "lost", 50000)]), 128000, "Stripe's own refunds count once");
  assert.equal(leftToRefund(278000, 278000, [row("dispute", "lost", 278000)]), 0, "never negative");
});

test("the renter is promised only what is still to come", () => {
  const all = "everything you paid";
  assert.equal(refundSentence({ state: "by_hand", amount: 278000 }, all), "We will refund everything you paid, $2,780.");
  assert.match(refundSentence({ state: "sent", amount: 278000, already: 0 }, all), /^We refunded everything you paid, \$2,780, to the card/);
  assert.equal(refundSentence({ state: "returned", amount: 278000 }, all), "Everything you paid, $2,780, has already gone back to you, so there is nothing more to refund.");
  assert.equal(refundSentence({ state: "by_hand", amount: 178000, already: 100000 }, all), "We will refund the rest, $1,780. $1,000 of everything you paid had already gone back to you.");
  assert.equal(refundSentence({ state: "by_hand", amount: null }, all), "We will refund everything you paid.");
});
