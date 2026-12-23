// npx tsx --test shared/agreement.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { AGREEMENT_TERMS_VERSION, agreementClauses } from "./agreement";

const text = (plan: number, trailer: { type: string; engineHourRate?: number | null }) =>
  agreementClauses({ monthlyRate: 139000, servicePlanMonthly: plan, depositPaid: false }, trailer).map((c) => c.text).join("\n");

test("the clauses name this rental's amounts and carry the late fee", () => {
  const t = text(25000, { type: "dry_van" });
  assert.match(t, /\$1,390\/month plus \$250\/month for the optional Service Plan \(\$1,640\/month in total\)/);
  assert.match(t, /5% late fee/);
  assert.match(t, /for a total of \$3,030/);
});

test("engine hours and engine work are mentioned only for a reefer", () => {
  assert.doesNotMatch(text(25000, { type: "dry_van" }), /engine/);
  assert.match(text(25000, { type: "reefer" }), /engine hours are included/);
  assert.match(text(0, { type: "reefer", engineHourRate: 350 }), /billed at \$3\.50 per hour/);
});

test("the agreement states the 30 days from pickup, the refund before it and the reserve fee", () => {
  const clauses = agreementClauses({ monthlyRate: 139000, servicePlanMonthly: 0, depositPaid: false }, { type: "dry_van" });
  const of = (title: string) => clauses.find((c) => c.title === title)?.text ?? "";
  assert.match(of("Rental term"), /first thirty \(30\) days from the pickup date/);
  assert.match(of("Cancellation before pickup"), /refunds everything Lessee has paid .*, except a reserve fee/);
  assert.match(of("Reserving the equipment"), /reserve fee of \$100, which holds the equipment for 48 hours.*not refundable/);
  // A change to a rental that is already paid offers no reservation.
  assert.ok(!agreementClauses({ monthlyRate: 139000, servicePlanMonthly: 0, depositPaid: true }, { type: "dry_van" }).some((c) => c.title === "Reserving the equipment"));
  assert.match(AGREEMENT_TERMS_VERSION, /^\d{4}-\d{2}-\d{2}$/);
});
