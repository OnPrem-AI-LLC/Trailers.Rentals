// npx tsx --test server/rate-limits.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { accountIdentifier, applyRateLimits } from "./rate-limits";

test("the account is the address or the link, however it is typed", () => {
  assert.equal(accountIdentifier({ username: " A@X.example " }, "username"), "a@x.example");
  assert.equal(accountIdentifier({ email: "a@x.example" }, "email"), "a@x.example");
  assert.equal(accountIdentifier({ token: "abc" }, "token"), "abc");
  assert.equal(accountIdentifier({ username: "decoy", email: "a@x.example" }, "email"), "a@x.example");
  for (const body of [undefined, null, {}, { username: { $ne: "" } }, { username: ["a"] }, { email: "a@x.example" }]) assert.equal(accountIdentifier(body, "username"), "");
});

test("one account's failures lock out that account from that address only", async () => {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  applyRateLimits(app);
  app.post("/api/auth/:action", (req, res) => res.status(req.body.password === "right" ? 200 : 401).end());
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address() as AddressInfo;
  const send = async (action: string, username: string, ip: string, password = "wrong", extra = {}) => (await fetch(`http://127.0.0.1:${port}/api/auth/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip }, body: JSON.stringify({ username, password, ...extra }),
  })).status;
  try {
    for (let i = 0; i < 30; i++) assert.equal(await send("login", "busy@x.example", "10.0.0.1", "right"), 200); // signing in is not an attempt
    for (let i = 0; i < 10; i++) assert.equal(await send("login", "a@x.example", "10.0.0.1"), 401);
    assert.equal(await send("login", "A@X.example", "10.0.0.1", "right"), 429);
    assert.equal(await send("login", "b@x.example", "10.0.0.1", "right"), 200); // a colleague
    assert.equal(await send("login", "a@x.example", "10.0.0.2", "right"), 200); // the owner, elsewhere
    assert.equal(await send("forgot-password", "a@x.example", "10.0.0.1"), 401); // its own count
    // A field the route ignores buys no new count.
    for (let i = 0; i < 5; i++) assert.equal(await send("forgot-password", `decoy${i}`, "10.0.0.3", "wrong", { email: "a@x.example" }), 401);
    assert.equal(await send("forgot-password", "decoy5", "10.0.0.3", "wrong", { email: "a@x.example" }), 429);
    for (let i = 0; i < 10; i++) assert.equal(await send("reset-password", `decoy${i}`, "10.0.0.3", "wrong", { token: "t1" }), 401);
    assert.equal(await send("reset-password", "decoy", "10.0.0.3", "wrong", { token: "t1" }), 429);
    // Many accounts from one address meet the looser limit.
    let answer = 0;
    for (let i = 0; i < 100 && answer !== 429; i++) answer = await send("login", `u${i}@x.example`, "10.0.0.1");
    assert.equal(answer, 429);
  } finally {
    server.close();
  }
});
