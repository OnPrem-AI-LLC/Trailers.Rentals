// What an admin may do to a rental at each stage. The server enforces these
// rules and the admin pages use the same ones to decide what to offer.

import { RESERVE_REMINDER_HOURS, monthlyTotalCents, type PricedRental } from "./pricing";
import type { Rental, Trailer } from "./schema";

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

/** Those open to this rental. One that never left the yard is cancelled, not completed: everything paid goes back. */
export function statusMoves(r: PickupRecord): readonly string[] {
  return (STATUS_MOVES[r.status] ?? []).filter((to) => to !== "completed" || !neverPickedUp(r));
}

/** The renter has the trailer. A cancelled rental can still be waiting for its return. */
export function trailerIsOut(r: Pick<Rental, "status" | "pickupConfirmedAt" | "returnConfirmedAt">): boolean {
  if (r.status === "completed" || r.returnConfirmedAt) return false;
  return r.status === "active_in_use" || !!r.pickupConfirmedAt;
}

/** The first payment can be made: due after signing, or still open on a rental an admin activated without it. */
export const owesFirstPayment = (r: Pick<Rental, "status" | "depositPaid">) => !r.depositPaid && (r.status === "pending_payment" || isLive(r));

/** The renter can hold the trailer with the reserve fee instead of paying in full: once, after signing. */
export const canReserve = (r: Pick<Rental, "status" | "depositPaid" | "reservePaidAt">) =>
  r.status === "pending_payment" && !r.depositPaid && !r.reservePaidAt;

/**
 *  held:     the rest of the first payment is due by reservedUntil
 *  ended:    that time has passed and nothing has been done about it yet
 *  lapsed:   it passed unpaid, which cancelled the rental
 *  credited: the first payment came in and the fee was part of it
 */
export type ReserveState = "none" | "held" | "ended" | "lapsed" | "credited";

type Reserved = Pick<Rental, "status" | "depositPaid" | "reserveFeeAmount" | "reservedUntil" | "reserveLapsedAt">;

export function reserveState(r: Reserved, now: Date = new Date()): ReserveState {
  if (r.reserveLapsedAt) return "lapsed";
  if (r.reserveFeeAmount == null) return "none";
  if (r.depositPaid) return "credited";
  if (isClosed(r) || isLive(r) || !r.reservedUntil) return "none";
  return new Date(r.reservedUntil) > now ? "held" : "ended";
}

/**
 * The hold is over and the rental with it. Not while the renter waits to sign
 * terms we changed: they cannot pay then, and signing starts the hold again.
 */
export const holdHasLapsed = (r: Reserved, now: Date = new Date()) => r.status === "pending_payment" && reserveState(r, now) === "ended";

export function reserveReminderDue(r: Reserved & Pick<Rental, "reserveReminderSentAt">, now: Date): boolean {
  return r.status === "pending_payment" && !r.reserveReminderSentAt && reserveState(r, now) === "held"
    && r.reservedUntil!.getTime() - now.getTime() <= RESERVE_REMINDER_HOURS * 60 * 60 * 1000;
}

/** What active rentals bring in each month. The deposit is never revenue, and a rental whose first payment is outstanding pays nothing yet. */
export function monthlyRevenueCents(rentals: Pick<Rental, "status" | "depositPaid" | "monthlyRate" | "servicePlanMonthly">[]): number {
  return rentals.reduce((sum, r) => sum + (isLive(r) && r.depositPaid ? monthlyTotalCents(r) : 0), 0);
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

// ── A higher price waits for the renter's signature ─────────────────────────

type PendingTerms = Pick<Rental, "pendingMonthlyRate" | "pendingServicePlanMonthly">;

export const hasPendingPrice = (r: PendingTerms) => r.pendingMonthlyRate != null || r.pendingServicePlanMonthly != null;

/** Nothing waits any more. */
export const NO_PENDING_PRICE = { pendingMonthlyRate: null, pendingServicePlanMonthly: null } as const;

/** The rental as its latest agreement prices it. Billing goes by the rental itself. */
export function termsToSign<R extends PendingTerms & { monthlyRate: number; servicePlanMonthly: number }>(r: R): R {
  return { ...r, monthlyRate: r.pendingMonthlyRate ?? r.monthlyRate, servicePlanMonthly: r.pendingServicePlanMonthly ?? r.servicePlanMonthly };
}

/** Whether either line goes up. A lower rent does not make up for an added Service Plan. */
export function raisesPrice(now: PricedRental, next: PricedRental): boolean {
  return next.monthlyRate > now.monthlyRate || (next.servicePlanMonthly ?? 0) > (now.servicePlanMonthly ?? 0);
}

// ── Holding a trailer ───────────────────────────────────────────────────────

/** On the public site, and open to applications. An open rental holds its trailer from the moment it is created until it is closed or deleted. */
export function isListable(trailer: Pick<Trailer, "status">, openRental: Pick<Rental, "status"> | null | undefined): boolean {
  return trailer.status === "available" && !(openRental && !isClosed(openRental));
}

/** Why a trailer is held, for the admin. */
export function holdReason(r: Pick<Rental, "id" | "status">): string {
  return `rental #${r.id.slice(-8).toUpperCase()}, ${r.status.replace(/_/g, " ")}`;
}

/** Trailers with more than one open rental. The unique index cannot be created while there are any. */
export function doubleBookings(open: Pick<Rental, "id" | "trailerId">[]): { trailerId: string; rentalIds: string[] }[] {
  const byTrailer = new Map<string, string[]>();
  for (const r of open) byTrailer.set(r.trailerId, [...(byTrailer.get(r.trailerId) ?? []), r.id]);
  return Array.from(byTrailer, ([trailerId, rentalIds]) => ({ trailerId, rentalIds })).filter((x) => x.rentalIds.length > 1);
}

// ── The end of a rental ─────────────────────────────────────────────────────

export type ReturnScan = "confirm" | "report" | "already_reported" | "already_confirmed" | "refused";

/** What the return page may do. Only an admin confirms, and only that closes the rental; a renter's word is recorded. */
export function returnScan(isAdmin: boolean, r: Pick<Rental, "status" | "pickupConfirmedAt" | "returnConfirmedAt" | "returnReportedAt">): ReturnScan {
  if (r.returnConfirmedAt) return "already_confirmed";
  // Nothing can come back before a pickup. An unrecorded one is recorded first, or the rental is cancelled.
  if (!trailerIsOut(r)) return "refused";
  if (isAdmin) return "confirm";
  return r.returnReportedAt ? "already_reported" : "report";
}

/** When the renter gave notice, however it was recorded. */
export const noticeAt = (r: Pick<Rental, "noticeGivenAt" | "subscriptionCancelRequestedAt">) => r.subscriptionCancelRequestedAt ?? r.noticeGivenAt;

export type PickupRecord = Pick<Rental, "status" | "depositPaid" | "startDate" | "pickedUpAt" | "pickupConfirmedAt">;

const noPickupOnFile = (r: PickupRecord) => !r.pickedUpAt && !r.pickupConfirmedAt && r.status !== "active_in_use";

/**
 * Paid and started, with no pickup on file. Only a rental from before
 * 2026-12-23 can be like this: its 30 days and its billing run from the payment,
 * and the pickup was often not recorded. Nobody but the yard knows whether the
 * trailer is out, so it counts as started and nothing is refunded by itself.
 */
export const pickupUnrecorded = (r: PickupRecord): boolean => noPickupOnFile(r) && r.depositPaid && !!r.startDate;

/** The renter never had a trailer on this rental, so cancelling it refunds everything. */
export const neverPickedUp = (r: PickupRecord): boolean => noPickupOnFile(r) && !pickupUnrecorded(r);

/** The paid 30 days were started by the pickup on file, and not by the payment or by an admin. Taking that pickup back takes the date back too. */
export const startedByPickup = (r: Pick<Rental, "startDate" | "pickupConfirmedAt">): boolean =>
  r.startDate?.getTime() === r.pickupConfirmedAt?.getTime();

/** Still open, and no trailer has left the yard: the renter may ask to cancel, and an admin refunds in full. */
export const beforePickup = (r: PickupRecord) => !isClosed(r) && neverPickedUp(r);

export const awaitingPickup = (r: PickupRecord) =>
  r.status === "active" && r.depositPaid && neverPickedUp(r);

export const AWAITING_PICKUP_LABEL = "Paid, awaiting pickup";

/** Which of a company's documents its own renter may open: not the internal ones, except the agreements they signed. */
export function renterMayOpen(doc: { isAdminOnly: boolean; type: string; rentalId: string | null }): boolean {
  return !doc.isAdminOnly || (doc.type === "agreement" && !!doc.rentalId);
}

/** A rate or trailer change that ends on anything but the trailer's list price needs a reason. */
export function rateNeedsReason(o: { rate: number; listPrice: number; rateChanged: boolean; trailerChanged: boolean }): boolean {
  return (o.rateChanged || o.trailerChanged) && o.rate !== o.listPrice;
}

/** Applications nobody acted on, or that were turned down, can be deleted if no rental came of them. */
export const DELETABLE_APPLICATION_STATUSES = ["pending", "needs_info", "rejected"];
