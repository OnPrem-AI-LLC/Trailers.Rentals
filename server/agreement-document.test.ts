// npx tsx --test server/agreement-document.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Company, Rental, Trailer } from "@shared/schema";
import { agreementClauses } from "@shared/agreement";
import { agreementPaymentRows } from "@shared/pricing";
import { signedAgreementHtml } from "./agreement-document";

const rental = { id: "r-1", agreementVersion: 3, monthlyRate: 139000, servicePlanMonthly: 25000, depositPaid: false, depositAmount: null } as Rental;
const trailer = { type: "dry_van", vin: "TESTVIN0000000001", unitNumber: "T1", make: "Wabash", model: null, year: "2014", engineHourRate: null } as Trailer;
const company = { name: "Tom & <b>Jerry</b> Carrier", ownerName: "Pat Example", dotNumber: "1234567", phone: "555-0100" } as Company;
const html = signedAgreementHtml({
  rental, trailer, company, renterEmail: "renter@example.com", amendment: true, signedByName: `Pat "<script>" Example`,
  signedAt: new Date("2026-12-23T03:00:00Z"), pickupText: undefined, signaturePng: Buffer.from("png"), ipAddress: "10.0.0.1",
});
const escaped = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

test("the stored copy carries every clause and payment line the renter read", () => {
  for (const c of agreementClauses(rental, trailer)) assert.ok(html.includes(escaped(c.text)), c.title);
  for (const row of agreementPaymentRows(rental)) assert.ok(html.includes(escaped(row.value)), row.label);
});

test("the stored copy says who signed, which version, when at the yard and from where", () => {
  assert.match(html, /<td>Version<\/td><td>3 \(replaces the earlier agreement/);
  assert.match(html, /December 22, 2026/);
  assert.match(html, /2026-12-23T03:00:00\.000Z/);
  assert.match(html, /IP Address: 10\.0\.0\.1/);
});

test("what the renter typed cannot become markup", () => {
  assert.doesNotMatch(html, /<script>|<b>Jerry/);
  assert.match(html, /Tom &amp; &lt;b&gt;Jerry/);
});
