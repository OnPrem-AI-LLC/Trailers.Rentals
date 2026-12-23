// npx tsx --test shared/account-rules.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { SIGN_UPS_REPLACED_PER_DAY, SIGN_UP_KEPT_MINUTES, UNCONFIRMED_ACCOUNT_DAYS, invitePath, isExpiredSignUp, isReplaceableSignUp, mayReplaceSignUpNow, neverRegistered } from "./account-rules";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-23T12:00:00Z");
const none = { rentals: 0, applications: 0, documents: 0 };
const signUp = { role: "renter", isActive: true, emailVerifiedAt: null, inviteToken: null, companyId: null, emailVerificationExpiry: new Date(NOW.getTime() - (UNCONFIRMED_ACCOUNT_DAYS + 1) * DAY) };

test("an unconfirmed sign-up with nothing on it can be replaced", () => {
  assert.equal(isReplaceableSignUp(signUp, none), true);
});

test("no other account can be replaced or expires", () => {
  const others = [{ role: "admin" }, { isActive: false }, { emailVerifiedAt: NOW }, { inviteToken: "t" }, { companyId: "c" }];
  for (const over of others) {
    assert.equal(isReplaceableSignUp({ ...signUp, ...over }, none), false, JSON.stringify(over));
    assert.equal(isExpiredSignUp({ ...signUp, ...over }, none, NOW), false, JSON.stringify(over));
  }
  for (const key of ["rentals", "applications", "documents"] as const) {
    assert.equal(isReplaceableSignUp(signUp, { ...none, [key]: 1 }), false, key);
    assert.equal(isExpiredSignUp(signUp, { ...none, [key]: 1 }, NOW), false, key);
  }
});

test("a sign-up is left alone at first, and replaced only so often in a day", () => {
  const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60 * 1000);
  assert.equal(mayReplaceSignUpNow({ createdAt: minutesAgo(SIGN_UP_KEPT_MINUTES - 1) }, [], NOW), false);
  const old = { createdAt: minutesAgo(SIGN_UP_KEPT_MINUTES) };
  assert.equal(mayReplaceSignUpNow(old, [], NOW), true);
  const times = (n: number, at: Date) => Array.from({ length: n }, () => at);
  assert.equal(mayReplaceSignUpNow(old, times(SIGN_UPS_REPLACED_PER_DAY - 1, minutesAgo(60)), NOW), true);
  assert.equal(mayReplaceSignUpNow(old, times(SIGN_UPS_REPLACED_PER_DAY, minutesAgo(60)), NOW), false);
  assert.equal(mayReplaceSignUpNow(old, times(SIGN_UPS_REPLACED_PER_DAY, minutesAgo(25 * 60)), NOW), true, "yesterday's do not count");
});

test("a sign-up expires some days after its last link ran out, and never when it was sent none", () => {
  assert.equal(isExpiredSignUp(signUp, none, NOW), true);
  assert.equal(isExpiredSignUp({ ...signUp, emailVerificationExpiry: new Date(NOW.getTime() - (UNCONFIRMED_ACCOUNT_DAYS - 1) * DAY) }, none, NOW), false);
  assert.equal(isExpiredSignUp({ ...signUp, emailVerificationExpiry: null }, none, NOW), false);
});

test("an invite nobody used is told from a closed account by its password", () => {
  assert.equal(neverRegistered({ isActive: false, password: "" }), true);
  assert.equal(neverRegistered({ isActive: false, password: "ab12".repeat(16) }), true);
  assert.equal(neverRegistered({ isActive: false, password: "$2b$10$abcdefghijklmnopqrstuv" }), false);
  assert.equal(neverRegistered({ isActive: true, password: "" }), false);
});

test("each role's invite opens its own page", () => {
  assert.equal(invitePath("admin", "t"), "/register/admin/t");
  assert.equal(invitePath("renter", "t"), "/register/t");
});
