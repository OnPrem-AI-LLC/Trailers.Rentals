// npx tsx --test shared/renter-progress.test.ts
import { PHONE_HREF } from "./constants";
import { test } from "node:test";
import assert from "node:assert/strict";
import { applicationStage, rentalOf, rentalStage, renterProgress, type ProgressApplication, type ProgressRental, type RenterState } from "./renter-progress";

const app = (over: Partial<ProgressApplication> = {}): ProgressApplication => ({ id: "a1", status: "approved", createdAt: "2026-12-20T00:00:00Z", ...over });
const rental = (over: Partial<ProgressRental> = {}): ProgressRental => ({
  id: "r1", applicationId: "a1", status: "pending_agreement", depositPaid: false, startDate: null, stripeSubscriptionId: null,
  createdAt: "2026-12-21T00:00:00Z", agreementResignRequestedAt: null, subscriptionEndsAt: null, ...over,
});
const state = (over: Partial<RenterState> = {}): RenterState => ({
  hasCompany: true, docsStatus: "submitted", mcNumber: "MC-123456", docTypes: ["coi", "certificate_of_authority"], applications: [app()], rentals: [], ...over,
});
const at = (s: RenterState) => { const p = renterProgress(s); return [p.step, p.action?.to ?? null, p.outstanding.map((o) => o.to)]; };

test("a new account is sent to the trailers, not to the document upload", () => {
  assert.deepEqual(at(state({ hasCompany: false, docsStatus: "not_submitted", docTypes: [], applications: [] })), [1, "/#trailers", []]);
});

test("each stage in order has at most one next action", () => {
  assert.deepEqual(at(state({ applications: [app({ status: "pending" })], docTypes: [], docsStatus: "not_submitted", hasCompany: false })), [1, null, []]);
  assert.deepEqual(at(state({ applications: [app({ status: "needs_info", replyPath: "/applications/respond/t" })] })), [1, "/applications/respond/t", []]);
  assert.deepEqual(at(state({ applications: [app({ status: "needs_info", replyPath: null })] })), [1, null, []]);
  assert.deepEqual(at(state({ docTypes: ["coi"], docsStatus: "not_submitted" })), [2, "#documents", []]);
  assert.deepEqual(at(state({ docsStatus: "not_submitted" })), [2, "submit-documents", []]);
  assert.deepEqual(at(state()), [2, null, []]);
  assert.deepEqual(at(state({ docsStatus: "reviewed" })), [3, null, []]);
  assert.deepEqual(at(state({ rentals: [rental()] })), [3, "/agreement/r1", []]);
  assert.deepEqual(at(state({ rentals: [rental({ status: "pending_payment" })] })), [4, "/dashboard/payment/r1", []]);
  assert.deepEqual(at(state({ rentals: [rental({ status: "active", depositPaid: true, stripeSubscriptionId: "sub_1" })] })), [5, PHONE_HREF || "mailto:info@trailers.rentals", []]);
});

test("only the missing certificate is asked for", () => {
  assert.equal(applicationStage(app(), state({ docTypes: ["coi"], docsStatus: "not_submitted" })).action?.label, "Upload your Certificate of Authority");
  // Without an MC number there is no such certificate to ask for.
  const privateCarrier = applicationStage(app(), state({ mcNumber: null, docTypes: ["coi"], docsStatus: "not_submitted" }));
  assert.equal(privateCarrier.action?.to, "submit-documents");
  assert.doesNotMatch(applicationStage(app(), state({ mcNumber: null, docTypes: [], docsStatus: "not_submitted" })).text, /Authority/);
});

test("missing documents do not hide an agreement that is ready", () => {
  assert.deepEqual(at(state({ docTypes: [], docsStatus: "not_submitted", rentals: [rental()] })), [3, "/agreement/r1", ["#documents"]]);
});

test("a rental in use has no step, but still says what is outstanding", () => {
  const used = { status: "active_in_use", depositPaid: true, startDate: "2026-12-22T00:00:00Z" };
  assert.deepEqual(at(state({ rentals: [rental({ ...used, stripeSubscriptionId: "sub_1" })] })), [null, null, []]);
  assert.deepEqual(at(state({ rentals: [rental(used)] })), [null, null, ["#rental-r1"]]);
  assert.deepEqual(at(state({ rentals: [rental({ ...used, stripeSubscriptionId: "sub_1", agreementResignRequestedAt: "2026-12-22T00:00:00Z" })] })), [null, "/agreement/r1", []]);
});

test("monthly billing is not asked for before the pickup", () => {
  assert.deepEqual(at(state({ rentals: [rental({ status: "active", depositPaid: true })] }))[2], []);
});

test("changed terms before pickup keep step 5", () => {
  const p = at(state({ rentals: [rental({ status: "active", depositPaid: true, stripeSubscriptionId: "sub_1", agreementResignRequestedAt: "2026-12-22T00:00:00Z" })] }));
  assert.deepEqual(p, [5, "/agreement/r1", []]);
});

test("a second application moves the tracker while the first trailer is in use", () => {
  const rentals = [rental({ status: "active_in_use", depositPaid: true, stripeSubscriptionId: "sub_1" })];
  assert.deepEqual(at(state({ applications: [app(), app({ id: "a2", status: "pending", createdAt: "2026-12-22T00:00:00Z" })], rentals })), [1, null, []]);
});

test("a rental made without its application still counts", () => {
  const rentals = [rental({ applicationId: null, status: "active_in_use", depositPaid: true, stripeSubscriptionId: "sub_1" })];
  assert.deepEqual(at(state({ rentals })), [null, null, []]);
});

test("a cancelled rental gives way to the one that replaced it", () => {
  const old = rental({ id: "r0", status: "cancelled", createdAt: "2026-12-23T00:00:00Z" });
  assert.equal(rentalOf("a1", [old, rental()])?.id, "r1");
  assert.equal(rentalOf("a1", [old])?.id, "r0");
});

test("an overdue payment comes first and goes away when it is paid, also on a closed rental", () => {
  const used = { status: "active_in_use", depositPaid: true, stripeSubscriptionId: "sub_1", startDate: "2026-12-22T00:00:00Z" };
  assert.deepEqual(at(state({ docTypes: [], rentals: [rental({ ...used, paymentOverdueSince: "2027-01-22T00:00:00Z" })] }))[2], ["#rental-r1", "#documents"]);
  assert.deepEqual(at(state({ rentals: [rental(used)] }))[2], []);
  assert.deepEqual(at(state({ rentals: [rental({ ...used, status: "completed", paymentOverdueSince: "2027-01-22T00:00:00Z" })] }))[2], ["#rental-r1"]);
});

test("a rental activated without its first payment still asks for it", () => {
  assert.deepEqual(at(state({ rentals: [rental({ status: "active" })] }))[2], ["/dashboard/payment/r1"]);
});

test("a paid rental says it waits for pickup and when the 30 days start", () => {
  const p = renterProgress(state({ rentals: [rental({ status: "active", depositPaid: true })] }));
  assert.equal(p.step, 5);
  assert.match(p.text, /waiting for pickup\. Your 30 days start the day you pick it up/);
});

test("a request to cancel leaves nothing for the renter to do", () => {
  const asked = { cancelRequestedAt: "2026-12-22T00:00:00Z" };
  assert.deepEqual(at(state({ rentals: [rental({ status: "active", depositPaid: true, ...asked })] })), [5, null, []]);
  // It keeps the step it was on: nothing unsigned or unpaid is shown as done.
  assert.deepEqual(at(state({ rentals: [rental({ status: "pending_payment", ...asked })] })), [4, null, []]);
  assert.deepEqual(at(state({ rentals: [rental(asked)] })), [3, null, []]);
  // After a pickup an old request means nothing.
  assert.equal(at(state({ rentals: [rental({ status: "pending_payment", ...asked, pickedUpAt: "2026-12-22T00:00:00Z" })] }))[1], "/dashboard/payment/r1");
});

test("a lapsed reservation says what happened to the rental and the fee", () => {
  const gone = rental({ status: "cancelled", reservedUntil: "2026-12-22T17:00:00Z", reserveLapsedAt: "2026-12-22T17:03:00Z" });
  assert.match(rentalStage(gone).text, /ended on Tuesday, December 22 at 12:00 PM EST before the rest.*not refunded/);
});
