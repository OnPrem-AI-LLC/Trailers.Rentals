/**
 * Something about a rental's money that only a person can put right: a refund
 * to make, a payment that arrived for a cancelled rental, a subscription
 * Stripe would not cancel. Written to the audit log and emailed to the admin,
 * once per `dedupeKey`, so a replayed webhook does not repeat it. Returns whether
 * this call was the one that did.
 */

import { storage } from "./storage";
import { sendActionRequiredAdminEmail } from "./email-service";

export async function raiseActionRequired(opts: {
  rentalId: string;
  actionType: string;
  /** Short, for the email subject. */
  title: string;
  message: string;
  dedupeKey: string;
  /** Worth an email, but nothing is left to do. */
  forInformation?: boolean;
  metadata?: Record<string, unknown>;
  userId?: string | null;
  ipAddress?: string | null;
}): Promise<boolean> {
  const seen = await storage.hasAuditLog({
    entityType: "rental",
    entityId: opts.rentalId,
    actionTypes: [opts.actionType],
    metadata: { key: "dedupeKey", value: opts.dedupeKey },
  });
  if (seen) return false;

  // Deliberately not caught: a caller such as the webhook must retry rather
  // than lose the only record that money needs attention.
  await storage.createAuditLog({
    userId: opts.userId ?? null,
    actionType: opts.actionType,
    entityType: "rental",
    entityId: opts.rentalId,
    description: `${opts.forInformation ? "" : "ACTION REQUIRED: "}${opts.message}`,
    metadata: JSON.stringify({ ...opts.metadata, dedupeKey: opts.dedupeKey }),
    isAdminEntry: true,
    ipAddress: opts.ipAddress ?? null,
  });
  try {
    await sendActionRequiredAdminEmail({ rentalId: opts.rentalId, title: opts.title, message: opts.message, forInformation: opts.forInformation });
  } catch (err) {
    console.error(`[action-required] email failed for rental ${opts.rentalId} (${opts.actionType}):`, err);
  }
  return true;
}
