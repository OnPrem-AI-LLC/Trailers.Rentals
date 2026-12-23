// npx tsx --test shared/admin-email.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { isAllowedAdminEmail } from "./admin-email";

test("addresses at the business's own domains", () => {
  for (const ok of ["info@trailers.rentals", "Sam@GetOnPrem.com", " a@trailers.rentals "]) assert.equal(isAllowedAdminEmail(ok), true, ok);
});

test("everything else, look-alikes included", () => {
  for (const bad of [
    "admin@deluxelogistics.com", "a@trailers.rentals.evil.example", "a@xtrailers.rentals", "a@mail.trailers.rentals",
    "trailers.rentals@evil.example", "a@trailers.rentals@evil.example", "trailers.rentals", "@trailers.rentals", "",
  ]) assert.equal(isAllowedAdminEmail(bad), false, bad);
});
