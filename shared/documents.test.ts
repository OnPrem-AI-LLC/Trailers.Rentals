// npx tsx --test shared/documents.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { hasMcNumber, missingDocs, renterMayDelete, requiredDocs } from "./documents";

test("the certificate of authority is needed only with an MC number", () => {
  assert.deepEqual(requiredDocs({ mcNumber: "MC-123456" }), ["coi", "certificate_of_authority"]);
  for (const mcNumber of [null, undefined, "", "  ", "N/A", "none", "0", "MC-000000"]) {
    assert.equal(hasMcNumber(mcNumber), false, String(mcNumber));
    assert.deepEqual(requiredDocs({ mcNumber }), ["coi"], String(mcNumber));
  }
});

test("the insurance certificate is always needed", () => {
  assert.deepEqual(missingDocs(["certificate_of_authority"], { mcNumber: null }), ["coi"]);
  assert.deepEqual(missingDocs(["coi"], { mcNumber: null }), []);
  assert.deepEqual(missingDocs(["coi"], { mcNumber: "123456" }), ["certificate_of_authority"]);
});

test("a renter removes only their own files that nobody has reviewed", () => {
  const doc = { isAdminOnly: false, rentalId: null, reviewedAt: null };
  assert.equal(renterMayDelete(doc), true);
  assert.equal(renterMayDelete({ ...doc, reviewedAt: new Date() }), false);
  assert.equal(renterMayDelete({ ...doc, isAdminOnly: true }), false);
  assert.equal(renterMayDelete({ ...doc, rentalId: "r1" }), false); // an earlier signed agreement
});
