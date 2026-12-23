/**
 * The Stripe events the site acts on. The endpoint is made by hand in the Stripe
 * dashboard and sends only what is ticked there: one that is missing never
 * arrives, and nothing else says so. Refunds, disputes and unpaid invoices have
 * no other way into the site. Keep in step with handleEvent in webhookHandlers.ts
 * and with .env.example (webhook-events.test.ts checks both).
 */

import type Stripe from "stripe";

export const WEBHOOK_PATH = "/api/stripe/webhook";

export const WEBHOOK_EVENTS = [
  "payment_intent.succeeded",
  "checkout.session.completed",
  "invoice.paid",
  "invoice.finalized",
  "invoice.payment_failed",
  "invoice.overdue",
  "invoice.voided",
  "invoice.marked_uncollectible",
  "charge.refunded",
  "refund.created",
  "refund.updated",
  "refund.failed",
  "charge.refund.updated",
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
  "customer.subscription.updated",
  "customer.subscription.deleted",
] as const satisfies readonly Stripe.Event.Type[];

type Endpoint = Pick<Stripe.WebhookEndpoint, "url" | "status" | "enabled_events">;

function hostOf(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * The handled events Stripe does not send to this site: "no_endpoint" when no
 * enabled endpoint points here. Two endpoints for the site count together.
 */
export function missingWebhookEvents(endpoints: Endpoint[], siteUrl: string): string[] | "no_endpoint" {
  const here = endpoints.filter((e) => e.status === "enabled" && hostOf(e.url) === hostOf(siteUrl) && new URL(e.url).pathname.replace(/\/$/, "") === WEBHOOK_PATH);
  if (!here.length) return "no_endpoint";
  const sent = new Set<string>(here.flatMap((e) => e.enabled_events));
  return sent.has("*") ? [] : WEBHOOK_EVENTS.filter((e) => !sent.has(e));
}

/** Read-only, on every start. Never throws: the site runs without it, only blind to those events. */
export async function warnAboutWebhookEvents(stripe: Stripe, siteUrl: string): Promise<void> {
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(hostOf(siteUrl) ?? "localhost")) return; // Stripe cannot reach it; the CLI forwards events there
  let missing: string[] | "no_endpoint";
  try {
    const endpoints: Stripe.WebhookEndpoint[] = [];
    for await (const e of stripe.webhookEndpoints.list({ limit: 100 })) endpoints.push(e);
    missing = missingWebhookEvents(endpoints, siteUrl);
  } catch (err) {
    console.warn(`[stripe] could not check which events the webhook endpoint sends: ${err instanceof Error ? err.message : err}`);
    return;
  }
  if (missing !== "no_endpoint" && !missing.length) return console.log("[stripe] the webhook endpoint sends every event the site uses");
  const line = "!".repeat(78);
  console.error([line, missing === "no_endpoint"
    ? `[stripe] WARNING: Stripe has no enabled webhook endpoint for ${siteUrl.replace(/\/$/, "")}${WEBHOOK_PATH}, in the mode of STRIPE_SECRET_KEY.`
    : "[stripe] WARNING: the webhook endpoint does not send everything the site acts on.",
  "Payments, refunds, disputes or unpaid invoices will not reach the site. In the Stripe dashboard, under Webhooks, add:",
  ...(missing === "no_endpoint" ? WEBHOOK_EVENTS : missing).map((e) => `  - ${e}`), line].join("\n"));
}
