// What an admin may do to a rental at each stage. The server enforces these
// rules and the admin pages use the same ones to decide what to offer.

import type { Rental } from "./schema";

export const LIVE_STATUSES: readonly string[] = ["active", "active_in_use"];
export const CLOSED_STATUSES: readonly string[] = ["completed", "cancelled"];

export const isLive = (r: Pick<Rental, "status">) => LIVE_STATUSES.includes(r.status);
export const isClosed = (r: Pick<Rental, "status">) => CLOSED_STATUSES.includes(r.status);

/**
 * Status changes an admin makes by hand. Signing and paying move a rental on
 * by themselves, and cancelling has its own action because it also deals with
 * billing, the trailer and the renter.
 */
export const STATUS_MOVES: Record<string, readonly string[]> = {
  pending_payment: ["active"],
  active: ["active_in_use", "completed"],
  active_in_use: ["active", "completed"],
};

/** The renter has the trailer. A cancelled rental can still be waiting for its return. */
export function trailerIsOut(r: Pick<Rental, "status" | "pickupConfirmedAt" | "returnConfirmedAt">): boolean {
  if (r.status === "completed" || r.returnConfirmedAt) return false;
  return r.status === "active_in_use" || !!r.pickupConfirmedAt;
}

/** An active rental whose terms changed after the renter signed. */
export function needsNewSignature(r: Pick<Rental, "status" | "agreementResignRequestedAt">): boolean {
  return isLive(r) && !!r.agreementResignRequestedAt;
}

export const canBeSigned = (r: Pick<Rental, "status" | "agreementResignRequestedAt">) =>
  r.status === "pending_agreement" || needsNewSignature(r);

/**
 * What changing the trailer, rate or Service Plan does to the agreement.
 *  save:   nothing was sent yet
 *  resend: the renter has an unsigned copy; send the new one
 *  void:   signed but not paid; the signature no longer counts
 *  amend:  active; the rental carries on while the renter signs the new terms
 */
export type TermsEffect = "save" | "resend" | "void" | "amend" | "refused";

export function termsEffect(r: Pick<Rental, "status" | "agreementSentAt">): TermsEffect {
  if (r.status === "pending_agreement") return r.agreementSentAt ? "resend" : "save";
  if (r.status === "pending_payment") return "void";
  return isLive(r) ? "amend" : "refused";
}

/** A rate or trailer change that ends on anything but the trailer's list price needs a reason. */
export function rateNeedsReason(o: { rate: number; listPrice: number; rateChanged: boolean; trailerChanged: boolean }): boolean {
  return (o.rateChanged || o.trailerChanged) && o.rate !== o.listPrice;
}

/** Applications nobody acted on, or that were turned down, can be deleted if no rental came of them. */
export const DELETABLE_APPLICATION_STATUSES = ["pending", "needs_info", "rejected"];
