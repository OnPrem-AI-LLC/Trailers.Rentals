// npx tsx --test server/first-payment.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type Stripe from "stripe";
import type { Rental } from "@shared/schema";
import { isFirstPaymentFor, isReserveFeeFor, paymentFromIntent, paymentProblem } from "./first-payment";

const rental = (over: Partial<Rental> = {}) => ({ id: "r1", trailerId: "t1", monthlyRate: 139000, servicePlanMonthly: 25000, reserveFeeAmount: null, ...over }) as Rental;
const intent = (received: number, metadata: Record<string, string> = {}) =>
  ({ id: "pi_1", amount_received: received, latest_charge: { refunded: false, amount_refunded: 0 }, metadata: { type: "deposit", rentalId: "r1", depositCents: "139000", creditCents: "0", ...metadata } }) as unknown as Stripe.PaymentIntent;

test("after a reserve fee the rest is enough, and both count as collected", () => {
  const reserved = rental({ reserveFeeAmount: 10000 });
  assert.equal(paymentProblem(reserved, intent(293000, { creditCents: "10000" })), null);
  assert.equal(paymentFromIntent(intent(293000, { creditCents: "10000" })).firstPaymentAmount, 303000);
  assert.equal(paymentFromIntent(intent(303000)).firstPaymentAmount, 303000);
});

test("a payment that counts a fee which is not there, or misses one that is, is not taken", () => {
  assert.equal(paymentProblem(rental(), intent(293000, { creditCents: "10000" }))?.kind, "wrong_amount");
  assert.equal(paymentProblem(rental({ reserveFeeAmount: 10000 }), intent(303000))?.kind, "other_terms");
});

test("the reserve fee is never mistaken for the first payment", () => {
  const fee = intent(10000, { type: "reserve" });
  assert.equal(isFirstPaymentFor(fee, "r1"), false);
  assert.equal(isReserveFeeFor(fee, "r1"), true);
  assert.equal(isReserveFeeFor(fee, "r2"), false);
});
