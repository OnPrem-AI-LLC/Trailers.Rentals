// npx tsx --test server/document-access.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { User } from "@shared/schema";

// The module loads the database client, which connects only on the first query. There is none here.
process.env.DATABASE_URL ??= "postgresql://nobody@127.0.0.1:1/none";

const user = (over: Partial<User>) => ({ role: "renter", companyId: "c1", emailVerifiedAt: new Date(), ...over }) as User;
const signed = { companyId: "c1", rentalId: "r1", type: "agreement", isAdminOnly: true };

test("a signed agreement opens for its own confirmed renter and for an admin, nobody else", async () => {
  const { canOpenDocument } = await import("./private-files");
  assert.equal(canOpenDocument(user({}), signed), true);
  assert.equal(canOpenDocument(user({ role: "admin", companyId: null }), signed), true);
  assert.equal(canOpenDocument(user({ companyId: "c2" }), signed), false);
  assert.equal(canOpenDocument(user({ companyId: null }), { ...signed, companyId: null }), false);
  assert.equal(canOpenDocument(user({ emailVerifiedAt: null }), signed), false);
  assert.equal(canOpenDocument(user({}), { ...signed, type: "signature" }), false);
});
