// npx tsx --test shared/agreement.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { agreementClauses } from "./agreement";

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
