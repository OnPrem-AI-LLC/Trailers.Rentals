// npx tsx --test server/stripe-invoice.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type Stripe from "stripe";
import { attemptKey, invoiceState, invoiceSubscriptionId, invoiceSubscriptionMetadata } from "./stripe-invoice";

const inv = (over: object) => over as unknown as Stripe.Invoice;

test("the subscription is found in the new and the old shape of an invoice", () => {
  assert.equal(invoiceSubscriptionId(inv({ parent: { subscription_details: { subscription: "sub_1" } } })), "sub_1");
  assert.equal(invoiceSubscriptionId(inv({ parent: { subscription_details: { subscription: { id: "sub_1" } } } })), "sub_1");
  assert.equal(invoiceSubscriptionId(inv({ subscription: "sub_2" })), "sub_2");
  assert.equal(invoiceSubscriptionId(inv({ subscription: { id: "sub_2" } })), "sub_2");
  assert.equal(invoiceSubscriptionId(inv({ parent: null, subscription: null })), null);
  assert.equal(invoiceSubscriptionMetadata(inv({ subscription_details: { metadata: { rentalId: "r1" } } })).rentalId, "r1");
  assert.deepEqual(invoiceSubscriptionMetadata(inv({})), {});
});

test("an invoice is owed only once a payment for it was missed", () => {
  const now = new Date("2026-12-22T12:00:00Z");
  const sec = now.getTime() / 1000;
  const state = (over: object) => invoiceState(inv({ status: "open", amount_remaining: 100, attempt_count: 1, collection_method: "charge_automatically", due_date: null, ...over }), now);
  assert.equal(state({}), "owed");
  assert.equal(state({ attempt_count: 0 }), "not_due");
  assert.equal(state({ status: "draft" }), "not_due");
  for (const status of ["paid", "void", "uncollectible"]) assert.equal(state({ status }), "settled");
  const sent = { collection_method: "send_invoice" };
  assert.equal(state({ ...sent, due_date: sec + 60 }), "not_due", "a card refused before the due date");
  assert.equal(state({ ...sent, due_date: sec - 60, attempt_count: 0 }), "owed");
});

test("each try has its own key, and the same try the same one", () => {
  assert.equal(attemptKey({ id: "in_1", attempt_count: 1 }), attemptKey({ id: "in_1", attempt_count: 1 }));
  assert.notEqual(attemptKey({ id: "in_1", attempt_count: 1 }), attemptKey({ id: "in_1", attempt_count: 2 }));
});
