/** Reading a Stripe invoice: which subscription and rental it bills. No calls, no database. */

import type Stripe from "stripe";

/**
 * Where invoices kept these until API version 2025-03-31. A webhook endpoint
 * sends the version it was created with, whatever version this server asks for.
 */
interface OldInvoice {
  subscription?: string | { id: string } | null;
  subscription_details?: { metadata?: Stripe.Metadata | null } | null;
}

export function idOf(ref: string | { id: string } | null | undefined): string | null {
  if (!ref) return null;
  return typeof ref === "string" ? ref : ref.id;
}

export function invoiceSubscriptionId(inv: Stripe.Invoice): string | null {
  return idOf(inv.parent?.subscription_details?.subscription) ?? idOf((inv as OldInvoice).subscription);
}

/** What the subscription's metadata said when the invoice was made. */
export function invoiceSubscriptionMetadata(inv: Stripe.Invoice): Stripe.Metadata {
  return inv.parent?.subscription_details?.metadata ?? (inv as OldInvoice).subscription_details?.metadata ?? {};
}

export type InvoiceState = "owed" | "settled" | "not_due";

/**
 * Whether an invoice is money the renter owes and has not paid. "settled" is
 * paid, voided or written off. A draft, or one no payment was tried for before
 * its due date, is not overdue.
 */
export function invoiceState(inv: Pick<Stripe.Invoice, "status" | "amount_remaining" | "attempt_count" | "collection_method" | "due_date">, now: Date): InvoiceState {
  if (inv.status === "paid" || inv.status === "void" || inv.status === "uncollectible") return "settled";
  if (inv.status !== "open" || inv.amount_remaining <= 0) return "not_due";
  // One the renter pays from an email has a due date; a card refused before it is not a missed payment.
  if (inv.collection_method === "send_invoice") return inv.due_date !== null && inv.due_date * 1000 <= now.getTime() ? "owed" : "not_due";
  return inv.attempt_count > 0 ? "owed" : "not_due";
}

/** One email per try: Stripe can report the same failed try more than once, and through more than one event. */
export function attemptKey(inv: Pick<Stripe.Invoice, "id" | "attempt_count">): string {
  return `${inv.id}_attempt_${inv.attempt_count}`;
}
