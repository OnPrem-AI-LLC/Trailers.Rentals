// npx tsx --test shared/login-redirect.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { afterLoginPath } from "./login-redirect";

test("returns to a page on this site", () => {
  assert.equal(afterLoginPath("/admin/requests/abc", "admin"), "/admin/requests/abc");
  assert.equal(afterLoginPath("/pickup/abc?x=1", "renter"), "/pickup/abc?x=1");
});

test("never leaves the site", () => {
  for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "javascript:alert(1)", "", null]) {
    assert.equal(afterLoginPath(bad, "renter"), "/dashboard");
  }
});

test("a renter is not sent to an admin page, and nobody back to sign in", () => {
  assert.equal(afterLoginPath("/admin", "renter"), "/dashboard");
  assert.equal(afterLoginPath("/admin/requests/abc", "renter"), "/dashboard");
  assert.equal(afterLoginPath("/administrators", "renter"), "/administrators");
  assert.equal(afterLoginPath("/login?redirect=/login", "admin"), "/admin");
});
