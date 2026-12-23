// npx tsx --test server/webhook-events.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { WEBHOOK_EVENTS, missingWebhookEvents } from "./webhook-events";

const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8");
const sorted = (list: Iterable<string>) => Array.from(list).sort();

test("the list names exactly the events the handler acts on, and so does .env.example", () => {
  const handled = Array.from(read("webhookHandlers.ts").matchAll(/^\s*case '([a-z_.]+)':/gm), (m) => m[1]);
  assert.deepEqual(sorted(WEBHOOK_EVENTS), sorted(handled));
  const documented = Array.from(read("../.env.example").matchAll(/^#   ([a-z_]+\.[a-z_.]+)$/gm), (m) => m[1]);
  assert.deepEqual(sorted(WEBHOOK_EVENTS), sorted(documented));
});

test("an endpoint that leaves events out is found, whatever else is in the account", () => {
  const site = "https://site.example";
  const ours = (enabled_events: string[], over = {}) => ({ url: `${site}/api/stripe/webhook`, status: "enabled", enabled_events, ...over });
  const old = WEBHOOK_EVENTS.filter((e) => !/refund|dispute/.test(e));
  assert.deepEqual(missingWebhookEvents([ours([...WEBHOOK_EVENTS])], site), []);
  assert.deepEqual(missingWebhookEvents([ours(["*"])], `${site}/`), []);
  assert.deepEqual(missingWebhookEvents([ours(old)], site), WEBHOOK_EVENTS.filter((e) => /refund|dispute/.test(e)));
  assert.equal(missingWebhookEvents([ours(old), ours(["*"], { url: "https://other.example/api/stripe/webhook" })], site).length, 8, "another site's endpoint does not count");
  assert.equal(missingWebhookEvents([ours(["*"], { status: "disabled" })], site), "no_endpoint");
  assert.equal(missingWebhookEvents([ours(["*"], { url: `${site}/other` })], site), "no_endpoint");
  assert.equal(missingWebhookEvents([], site), "no_endpoint");
});
