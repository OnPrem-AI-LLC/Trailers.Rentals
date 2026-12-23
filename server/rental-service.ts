/**
 * What an admin can do to a rental: create it, send its agreement, edit it,
 * cancel it, delete it. The routes only parse the request; every rule is here
 * or in shared/rental-rules.ts.
 *
 * Every change is conditional on the status and agreement version that were
 * read (storage.updateRentalIfCurrent), because a renter may be signing or
 * paying at that moment.
 */

import { and, eq, isNotNull, isNull, inArray } from "drizzle-orm";
import {
  adminNotes, checkinPhotos, documents, engineHourEntries, rentalApplications, rentals, trailers,
  type InsertDocument, type Rental, type RentalApplication, type Trailer,
} from "@shared/schema";
import { SERVICE_PLAN, firstPaymentCents, formatCents } from "@shared/pricing";
import {
  DELETABLE_APPLICATION_STATUSES, canBeSigned, isClosed, isLive, needsNewSignature, rateNeedsReason, termsEffect, trailerIsOut,
  type TermsEffect,
} from "@shared/rental-rules";
import { formatUnitLabel } from "@shared/trailer-format";
import { raiseActionRequired } from "./action-required";
import { deleteFromCloudinary } from "./cloudinary";
import { db } from "./db";
import {
  sendAgreementChangeEmail, sendAgreementRequestEmail, sendPaymentLinkEmail, sendRentalCancelledEmail, sendRentalEndingEmail,
  trailerFields,
} from "./email-service";
import { closeOpenFirstPayments, listFirstPayments } from "./first-payment";
import { flagDepositRefund, stopBilling, type Actor } from "./rental-closeout";
import { isCurrent, storage, type UpdateRental } from "./storage";
import { getUncachableStripeClient } from "./stripeClient";
import {
  changeSubscriptionPrices, expireOpenCheckoutSessions, findLiveSubscriptionForRental, retrieveLiveSubscription, scheduledEnd,
} from "./subscription-service";

/** The request cannot be done as things stand. The message is for the admin and nothing was changed, unless it says so. */
export class RefusedError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const CHANGED_MEANWHILE = "This rental changed while you were working on it. Reload the page and try again.";

async function requireRental(id: string): Promise<Rental> {
  const rental = await storage.getRental(id);
  if (!rental) throw new RefusedError(404, "Rental not found");
  return rental;
}

function unitName(trailer: Trailer | null | undefined): string {
  return trailer ? formatUnitLabel(trailer) : "trailer";
}

/** The unique index on open rentals per trailer refused the write. */
function isDoubleBooking(err: unknown): boolean {
  return err instanceof Error && err.message.includes("idx_rentals_one_active_per_trailer");
}
const DOUBLE_BOOKED = "This trailer already has an open rental. Choose another trailer, or cancel or complete that rental first.";

async function log(rental: Pick<Rental, "id">, actor: Actor, actionType: string, description: string, metadata?: Record<string, unknown>): Promise<void> {
  try {
    await storage.createAuditLog({
      userId: actor.userId ?? null,
      actionType,
      entityType: "rental",
      entityId: rental.id,
      description,
      metadata: metadata ? JSON.stringify(metadata) : null,
      isAdminEntry: !!actor.isAdminEntry,
      ipAddress: actor.ipAddress ?? null,
    });
  } catch (err) {
    // The change itself is done; failing the request now would invite a repeat.
    console.error(`[rental] could not write audit entry ${actionType} for ${rental.id}:`, err);
  }
}

/** A trailer that can be promised to a renter. */
async function requireFreeTrailer(id: string): Promise<Trailer> {
  const trailer = await storage.getTrailer(id);
  if (!trailer) throw new RefusedError(404, "Trailer not found");
  if (trailer.status !== "available") throw new RefusedError(409, `This trailer is not available (status: ${trailer.status}). Choose another one.`);
  // It stays "available" until the first payment, so look for a pending rental too.
  if (await storage.getOpenRentalForTrailer(id)) throw new RefusedError(409, DOUBLE_BOOKED);
  return trailer;
}

function requireRateReason(o: { rate: number; listPrice: number; rateChanged: boolean; trailerChanged: boolean }, reason: string | undefined): void {
  if (rateNeedsReason(o) && !reason) {
    throw new RefusedError(400, `The rate of ${formatCents(o.rate)} differs from this trailer's list price of ${formatCents(o.listPrice)}. Give a reason.`);
  }
}

// ── Create ──────────────────────────────────────────────────────────────────

export interface NewRental {
  applicationId?: string;
  trailerId: string;
  companyId: string;
  /** Cents. Omitted: the trailer's list price. Any other rate needs a reason. */
  monthlyRate?: number;
  rateReason?: string;
  /** Cents per month. Omitted: follows the application's request. */
  servicePlanMonthly?: number;
}

export async function createRentalForAdmin(input: NewRental, actor: Actor): Promise<Rental> {
  const { applicationId, trailerId, companyId, rateReason } = input;
  const trailer = await requireFreeTrailer(trailerId);
  const company = await storage.getCompany(companyId);
  if (!company) throw new RefusedError(404, "Company not found");

  const application = applicationId ? await storage.getRentalApplication(applicationId) : undefined;
  if (applicationId) {
    if (!application) throw new RefusedError(404, "Application not found");
    if (application.status !== "approved") throw new RefusedError(409, "The application must be approved before a rental is created.");
    if (application.companyId !== companyId) throw new RefusedError(400, "The application belongs to a different company.");
  }

  const listPrice = trailer.priceMonthly;
  const monthlyRate = input.monthlyRate ?? listPrice;
  requireRateReason({ rate: monthlyRate, listPrice, rateChanged: true, trailerChanged: false }, rateReason);
  const planCents = input.servicePlanMonthly ?? (application?.servicePlan ? SERVICE_PLAN.monthlyCents : 0);

  let rental: Rental;
  try {
    rental = await storage.createRental({
      applicationId: applicationId ?? null,
      trailerId,
      companyId,
      monthlyRate,
      servicePlanMonthly: planCents,
      status: "pending_agreement",
      depositPaid: false,
    });
  } catch (err) {
    if (isDoubleBooking(err)) throw new RefusedError(409, DOUBLE_BOOKED);
    throw err;
  }

  const offList = monthlyRate !== listPrice;
  await log(rental, actor, "create_rental",
    `Created rental for ${company.name}: ${unitName(trailer)} (VIN ${trailer.vin}) at ${formatCents(monthlyRate)}/mo${planCents > 0 ? ` plus ${SERVICE_PLAN.name} ${formatCents(planCents)}/mo` : ""}`
      + (offList ? `. List price is ${formatCents(listPrice)}/mo; reason for the difference: ${rateReason}` : "")
      + (application && application.trailerId !== trailerId ? ". This is not the trailer the application asked for" : ""),
    {
      listPrice,
      rate: monthlyRate,
      rateReason: offList ? rateReason : null,
      servicePlanMonthly: planCents,
      applicationId: applicationId ?? null,
      requestedTrailerId: application?.trailerId ?? null,
      trailerId,
    });
  return rental;
}

// ── Emails to the renter ────────────────────────────────────────────────────

async function recipientOf(rental: Rental) {
  const [company, trailer] = await Promise.all([storage.getCompany(rental.companyId), storage.getTrailer(rental.trailerId)]);
  if (!company) throw new RefusedError(400, "No company is linked to this rental");
  return {
    company,
    letter: { rentalId: rental.id, renterEmail: company.email, renterName: company.ownerName, ...trailerFields(trailer), trailerName: unitName(trailer) },
  };
}

/** Email the link to sign: the first agreement, or the changed one of an active rental. Throws when the email is refused. */
export async function sendAgreement(
  rental: Rental,
  actor: Actor,
  opts: { updated?: boolean; billing?: { nextChargeAt: Date | null; prorated: boolean } } = {},
): Promise<void> {
  if (!canBeSigned(rental)) {
    throw new RefusedError(409, rental.status === "pending_payment"
      ? "The renter has already signed. Send the payment link instead."
      : "This rental has no agreement waiting for a signature.");
  }
  const { company, letter } = await recipientOf(rental);
  const amendment = needsNewSignature(rental);
  if (amendment) {
    await sendAgreementChangeEmail({
      ...letter,
      monthlyRate: rental.monthlyRate,
      servicePlanMonthly: rental.servicePlanMonthly,
      billing: opts.billing,
    });
  } else {
    await sendAgreementRequestEmail({
      ...letter,
      companyName: company.name,
      monthlyRate: rental.monthlyRate,
      servicePlanMonthly: rental.servicePlanMonthly,
      updated: opts.updated ?? rental.agreementVersion > 1,
    });
  }
  await storage.updateRental(rental.id, { agreementSentAt: new Date() });
  await log(rental, actor, "agreement_email_sent",
    `${amendment ? "Changed agreement" : "Agreement"} (version ${rental.agreementVersion}) sent to ${company.email} to sign`);
}

export async function sendPaymentLink(rental: Rental, actor: Actor): Promise<void> {
  if (rental.status !== "pending_payment" || rental.depositPaid) {
    throw new RefusedError(409, "This rental is not waiting for its first payment.");
  }
  const { company, letter } = await recipientOf(rental);
  await sendPaymentLinkEmail({ ...letter, monthlyRate: rental.monthlyRate, servicePlanMonthly: rental.servicePlanMonthly });
  await log(rental, actor, "payment_link_sent", `Link to the first payment of ${formatCents(firstPaymentCents(rental))} sent to ${company.email}`);
}

/** For an email that follows a change already made: say whether it went out, never fail the change. */
async function emailed(send: () => Promise<void>): Promise<boolean> {
  try {
    await send();
    return true;
  } catch (err) {
    console.error("[rental] email failed:", err);
    return false;
  }
}

// ── Signatures ──────────────────────────────────────────────────────────────

/** The signed copy on the rental, as admin-only documents, so a new version never loses it. */
function signedCopies(rental: Rental, uploadedBy: string | null | undefined): InsertDocument[] {
  const day = rental.agreementSignedAt?.toISOString().slice(0, 10) ?? "undated";
  const base = { companyId: rental.companyId, rentalId: rental.id, isAdminOnly: true, uploadedBy: uploadedBy ?? null };
  return [
    ...(rental.agreementUrl ? [{ ...base, type: "agreement", url: rental.agreementUrl, fileName: `Earlier agreement, signed ${day}.html` }] : []),
    ...(rental.signatureUrl ? [{ ...base, type: "signature", url: rental.signatureUrl, fileName: `Earlier signature, ${day}.png` }] : []),
  ];
}

/**
 * Record a signature given for the version in `rental`. An active rental keeps
 * its status and dates, and its earlier signed copy is kept with it. Returns
 * undefined when the rental changed, or was signed, in the meantime.
 */
export async function recordSignature(rental: Rental, signed: {
  signedAt: Date; signedByName: string; agreementUrl: string | null; signatureUrl: string | null; pickupDate: Date | null;
}): Promise<Rental | undefined> {
  const amendment = needsNewSignature(rental);
  return db.transaction(async (tx) => {
    const [row] = await tx.update(rentals).set({
      agreementSignedAt: signed.signedAt,
      signedByName: signed.signedByName,
      agreementUrl: signed.agreementUrl,
      signatureUrl: signed.signatureUrl,
      ...(amendment
        ? { agreementResignRequestedAt: null }
        : { status: "pending_payment", pickupDate: signed.pickupDate }),
    }).where(and(isCurrent(rental), amendment ? isNotNull(rentals.agreementResignRequestedAt) : undefined)).returning();
    if (!row) return undefined;
    const earlier = amendment ? signedCopies(rental, null) : [];
    if (earlier.length) await tx.insert(documents).values(earlier);
    return row;
  });
}

// ── Edit ────────────────────────────────────────────────────────────────────

export interface RentalEdit {
  /** The version on the admin's screen. */
  agreementVersion: number;
  trailerId?: string;
  monthlyRate?: number;
  rateReason?: string;
  servicePlan?: boolean;
  startDate?: Date | null;
  pickupDate?: Date | null;
  endDate?: Date | null;
  note?: string;
  /** Charge or credit the rest of the current month. Only for an active subscription. */
  prorate?: boolean;
}

export interface EditResult {
  rental: Rental;
  effect: TermsEffect | "none";
  /** null when the change calls for no email. */
  emailSent: boolean | null;
}

const DATE_FIELDS = ["startDate", "pickupDate", "endDate"] as const;

export async function editRental(id: string, edit: RentalEdit, actor: Actor & { userId: string }): Promise<EditResult> {
  const rental = await requireRental(id);
  if (rental.agreementVersion !== edit.agreementVersion) throw new RefusedError(409, CHANGED_MEANWHILE);

  // ── What is different from the row ──────────────────────────────────────
  const change: UpdateRental = {};
  for (const field of DATE_FIELDS) {
    const value = edit[field];
    if (value !== undefined && value?.getTime() !== rental[field]?.getTime()) change[field] = value;
  }
  if (edit.monthlyRate !== undefined && edit.monthlyRate !== rental.monthlyRate) change.monthlyRate = edit.monthlyRate;
  if (edit.servicePlan !== undefined && edit.servicePlan !== rental.servicePlanMonthly > 0) {
    change.servicePlanMonthly = edit.servicePlan ? SERVICE_PLAN.monthlyCents : 0;
  }
  if (edit.trailerId !== undefined && edit.trailerId !== rental.trailerId) change.trailerId = edit.trailerId;

  const rateChanged = change.monthlyRate !== undefined;
  const trailerChanged = change.trailerId !== undefined;
  const priceChanged = rateChanged || change.servicePlanMonthly !== undefined;
  const termsChanged = priceChanged || trailerChanged;
  const effect = termsChanged ? termsEffect(rental) : "none";

  // ── Whether it is allowed ───────────────────────────────────────────────
  if (Object.keys(change).length === 0 && !edit.note) throw new RefusedError(400, "Nothing was changed.");
  if (isClosed(rental) && Object.keys(change).length > 0) throw new RefusedError(409, `This rental is ${rental.status}. Only notes can be added.`);
  if (change.startDate !== undefined && rental.stripeSubscriptionId) {
    throw new RefusedError(409, "The start date cannot change once monthly billing is set up: Stripe keeps its own billing dates.");
  }
  const start = change.startDate !== undefined ? change.startDate : rental.startDate;
  const end = change.endDate !== undefined ? change.endDate : rental.endDate;
  if (change.startDate === null && (rental.depositPaid || isLive(rental))) {
    throw new RefusedError(400, "The start date cannot be removed: the first payment covers 30 days from it, and monthly billing starts after them.");
  }
  if (start && end && end < start) throw new RefusedError(400, "The return date is before the start date.");

  const newTrailer = change.trailerId ? await requireFreeTrailer(change.trailerId) : undefined;
  const oldTrailer = await storage.getTrailer(rental.trailerId);
  const listPrice = (newTrailer ?? oldTrailer)?.priceMonthly;
  if (listPrice !== undefined) {
    requireRateReason({ rate: change.monthlyRate ?? rental.monthlyRate, listPrice, rateChanged, trailerChanged }, edit.rateReason);
  }

  // ── Money on its way in for the old terms stops the change ──────────────
  const mayHaveOpenPayment = termsChanged && !rental.depositPaid;
  if (mayHaveOpenPayment && (rental.stripeCustomerId || rental.stripeDepositIntentId)) await requireNoPayment(rental);

  // ── Save ────────────────────────────────────────────────────────────────
  if (termsChanged) change.agreementVersion = rental.agreementVersion + 1;
  if (effect === "void") {
    Object.assign(change, {
      status: "pending_agreement",
      agreementSignedAt: null,
      agreementUrl: null,
      signatureUrl: null,
      signedByName: null,
      renewalConsentAt: null,
      renewalTermsVersion: null,
      stripeDepositIntentId: null,
    } satisfies UpdateRental);
  }
  let oldTrailerTo: string | null = null;
  if (effect === "amend") {
    change.agreementResignRequestedAt = new Date();
    if (trailerChanged) {
      oldTrailerTo = trailerIsOut(rental) ? "maintenance" : "available";
      // The pickup and its photos were of the old unit; the new one is picked up again.
      Object.assign(change, { trailerSwappedAt: new Date(), pickupConfirmedAt: null, status: "active" } satisfies UpdateRental);
    }
  }

  let billing: { subscriptionId: string; nextChargeAt: Date | null; prorated: boolean } | undefined;
  let updated = rental;
  if (Object.keys(change).length > 0) {
    try {
      updated = await db.transaction(async (tx) => {
        const [row] = await tx.update(rentals).set(change).where(isCurrent(rental)).returning();
        if (!row) throw new RefusedError(409, CHANGED_MEANWHILE);
        if (effect === "void") {
          const copies = signedCopies(rental, actor.userId);
          if (copies.length) await tx.insert(documents).values(copies);
        }
        if (effect === "amend" && newTrailer) {
          const taken = await tx.update(trailers).set({ status: "rented" })
            .where(and(eq(trailers.id, newTrailer.id), eq(trailers.status, "available"))).returning({ id: trailers.id });
          if (!taken.length) throw new RefusedError(409, "The new trailer was just taken. Choose another one.");
          await tx.update(trailers).set({ status: oldTrailerTo! }).where(eq(trailers.id, rental.trailerId));
        }
        // Last, inside the transaction: if Stripe refuses, everything above is undone.
        if (effect === "amend" && priceChanged) billing = await changeBilling(row, !!edit.prorate);
        return row;
      });
    } catch (err) {
      if (isDoubleBooking(err)) throw new RefusedError(409, DOUBLE_BOOKED);
      throw err;
    }
    // A payment page opened between the check above and the save shows the old
    // amount. It may be the renter's first, so the customer is read again.
    if (mayHaveOpenPayment) await closeLatePayments((await storage.getRental(id)) ?? updated, "the rental's terms changed");
  }

  // ── Record ──────────────────────────────────────────────────────────────
  if (edit.note) {
    await storage.createAdminNote({ authorId: actor.userId, entityType: "rental", entityId: id, body: edit.note, isPinned: false, isShared: false });
    await log(rental, actor, "note_added", "Admin added an internal note");
  }
  if (Object.keys(change).length > 0) await logEdit();

  let emailSent: boolean | null = null;
  if (effect === "resend" || effect === "void" || effect === "amend") {
    emailSent = await emailed(() => sendAgreement(updated, actor, { updated: true, billing }));
  }
  return { rental: (await storage.getRental(id)) ?? updated, effect, emailSent };

  async function logEdit() {
    const fields = Object.keys(change) as (keyof UpdateRental)[];
    const pick = (row: Rental) => Object.fromEntries(fields
      // Where the files are stored stays out of the log; the copies are under the rental's documents.
      .filter((f) => f !== "agreementUrl" && f !== "signatureUrl")
      .map((f) => [f, row[f] ?? null]));
    const said: string[] = [];
    if (rateChanged) said.push(`rate ${formatCents(rental.monthlyRate)} to ${formatCents(updated.monthlyRate)}`);
    if (change.servicePlanMonthly !== undefined) said.push(`${SERVICE_PLAN.name} ${updated.servicePlanMonthly > 0 ? `added at ${formatCents(updated.servicePlanMonthly)}` : "removed"}`);
    if (newTrailer) said.push(`trailer ${unitName(oldTrailer)} to ${unitName(newTrailer)}`);
    const dates = { startDate: "start date", pickupDate: "pickup date", endDate: "return date" };
    for (const f of DATE_FIELDS) if (change[f] !== undefined) said.push(dates[f]);
    const consequence = {
      none: "",
      refused: "",
      save: "",
      resend: ". The agreement is sent again",
      void: ". The signature is void and the new agreement must be signed; the earlier signed copy is kept under Documents",
      amend: ". The renter is asked to sign the changed agreement",
    }[effect];
    await log(rental, actor, "rental_updated_by_admin",
      `Admin edited the rental: ${said.join(", ")}${consequence}`
        + (billing ? `. Stripe bills the new amount from the next billing date${billing.prorated ? ", with proration for the current month" : ", without proration"}` : "")
        + (edit.rateReason && listPrice !== undefined && updated.monthlyRate !== listPrice ? `. Reason for the rate: ${edit.rateReason}` : ""),
      {
        fields,
        before: pick(rental),
        after: pick(updated),
        ...(edit.rateReason ? { rateReason: edit.rateReason, listPrice } : {}),
        ...(billing ? { stripeSubscriptionId: billing.subscriptionId, prorated: billing.prorated } : {}),
      });
    if (newTrailer) {
      const swaps = effect === "amend"
        ? [
            { trailer: rental.trailerId, text: `Swapped out of rental #${id.slice(-8).toUpperCase()}; now ${oldTrailerTo}` },
            { trailer: newTrailer.id, text: `Swapped into rental #${id.slice(-8).toUpperCase()}; now rented` },
          ]
        : [];
      for (const s of swaps) {
        await storage.createAuditLog({
          userId: actor.userId, actionType: "trailer_swapped", entityType: "trailer", entityId: s.trailer,
          description: s.text, metadata: JSON.stringify({ rentalId: id }), isAdminEntry: true, ipAddress: actor.ipAddress ?? null,
        }).catch((err) => console.error("[rental] could not log trailer swap:", err));
      }
    }
  }
}

/** Refuse when the first payment is in or processing; otherwise leave nothing the renter could still pay. */
async function requireNoPayment(rental: Rental): Promise<void> {
  let settled;
  try {
    settled = await closeOpenFirstPayments(await getUncachableStripeClient(), rental);
  } catch (err) {
    console.error(`[rental] could not close payments for ${rental.id}:`, err);
    throw new RefusedError(502, "Stripe could not close the renter's open payment, so the rental was not changed. Try again.");
  }
  if (!settled) return;
  throw new RefusedError(409, settled.status === "succeeded"
    ? "The renter has already paid in Stripe. Use \"Check Stripe for payment\" to record it, or refund it in Stripe, and then try again."
    : "The renter's payment is processing in Stripe. Wait for it to finish and try again.");
}

/** After the change is saved. Money that got in anyway is flagged when Stripe reports it (deposit-service). */
async function closeLatePayments(rental: Rental, why: string): Promise<void> {
  try {
    await closeOpenFirstPayments(await getUncachableStripeClient(), rental);
  } catch (err) {
    console.error(`[rental] ${rental.id}: could not check for late payment pages after ${why}:`, err);
  }
}

/** Runs inside the edit's transaction, so it must not touch the rental row. */
async function changeBilling(rental: Rental, prorate: boolean) {
  if (!rental.stripeCustomerId) return undefined;
  try {
    const stripe = await getUncachableStripeClient();
    // Stripe may have one the rental does not record yet (its webhook is on the way).
    const sub = (rental.stripeSubscriptionId ? await retrieveLiveSubscription(stripe, rental.stripeSubscriptionId) : null)
      ?? await findLiveSubscriptionForRental(stripe, rental.stripeCustomerId, rental.id);
    if (!sub) {
      // A billing setup page left open would start at the old price.
      await expireOpenCheckoutSessions(stripe, rental.stripeCustomerId, rental.id);
      return undefined;
    }
    const nextChargeAt = await changeSubscriptionPrices(stripe, sub, rental, { prorate });
    return { subscriptionId: sub.id, nextChargeAt, prorated: prorate };
  } catch (err) {
    console.error(`[rental] could not change billing for ${rental.id}:`, err);
    throw new RefusedError(502, `Stripe did not accept the new amount, so the rental was not changed. ${err instanceof Error ? err.message : ""}`.trim());
  }
}

// ── Complete and cancel ─────────────────────────────────────────────────────

/** Before closing a rental: no payment page open, no billing running. Throws, with the rental unchanged, if either fails. */
export async function settleBeforeClose(rental: Rental, how: string, actor: Actor): Promise<{ stopped: boolean }> {
  if (!rental.depositPaid && (rental.stripeCustomerId || rental.stripeDepositIntentId)) await requireNoPayment(rental);
  try {
    return await stopBilling(rental, how, actor);
  } catch (err) {
    console.error(`[rental] could not stop billing for ${rental.id}:`, err);
    throw new RefusedError(502, "Stripe did not confirm that monthly billing has stopped, so the rental was not changed. Try again.");
  }
}

export async function cancelRental(id: string, opts: { reason: string; archive?: boolean }, actor: Actor): Promise<{ rental: Rental; emailSent: boolean | null }> {
  const rental = await requireRental(id);
  if (isClosed(rental)) throw new RefusedError(409, `This rental is already ${rental.status}.`);

  const { stopped } = await settleBeforeClose(rental, "rental cancelled", actor);
  const out = trailerIsOut(rental);
  const now = new Date();
  const cancelled = await db.transaction(async (tx) => {
    // Not isCurrent: stopping billing just changed the row, and only the status matters here.
    const [row] = await tx.update(rentals).set({
      status: "cancelled",
      cancelledAt: now,
      cancelReason: opts.reason,
      cancelWhenBillingEnds: false,
      agreementResignRequestedAt: null,
      ...(opts.archive ? { archivedAt: now } : {}),
      // An older rental set to "in use" by hand has no pickup time, and the return page needs to know it is out.
      ...(out && !rental.pickupConfirmedAt ? { pickupConfirmedAt: rental.pickupDate ?? now } : {}),
    }).where(and(eq(rentals.id, id), eq(rentals.status, rental.status), eq(rentals.trailerId, rental.trailerId))).returning();
    // A trailer is only taken off the site once a rental is active. One the
    // renter still has stays "rented" until its return is confirmed.
    if (row && isLive(rental) && !out) {
      await tx.update(trailers).set({ status: "available" }).where(and(eq(trailers.id, rental.trailerId), eq(trailers.status, "rented")));
    }
    return row;
  });
  if (!cancelled) {
    throw new RefusedError(409, `This rental changed while it was being cancelled, so it is not cancelled yet.${stopped ? " Its monthly billing has already been stopped." : ""} Reload the page and try again.`);
  }

  await log(rental, actor, "rental_cancelled",
    `Rental cancelled (it was ${rental.status.replace(/_/g, " ")}). Reason: ${opts.reason}.`
      + (stopped ? " Monthly billing stopped." : "")
      + (out ? " The renter still has the trailer; it stays rented until the return is confirmed." : isLive(rental) ? " The trailer is available again." : ""),
    { before: { status: rental.status }, after: { status: "cancelled" }, reason: opts.reason, archived: !!opts.archive, trailerOut: out });

  // The renter can have finished paying or setting up billing in the last second.
  if (!rental.depositPaid) await closeLatePayments(cancelled, "it was cancelled");
  if (cancelled.stripeCustomerId) {
    await stopBilling(cancelled, "rental cancelled", actor).catch(async (err) => {
      console.error(`[rental] second billing check failed for ${id}:`, err);
      await raiseActionRequired({
        rentalId: id,
        actionType: "subscription_cancel_failed",
        title: "check that monthly billing stopped",
        message: "The rental was cancelled, but Stripe could not be asked again whether any monthly billing is left. Check the customer in the Stripe dashboard.",
        dedupeKey: "cancel_recheck",
        userId: actor.userId,
        ipAddress: actor.ipAddress,
      });
    });
  }
  await flagDepositRefund(cancelled, actor);

  // A renter who was never sent the agreement has not heard of this rental.
  if (rental.status === "pending_agreement" && !rental.agreementSentAt) return { rental: cancelled, emailSent: null };
  const emailSent = await emailed(async () => {
    const { letter } = await recipientOf(rental);
    await sendRentalCancelledEmail({
      ...letter,
      billingStopped: stopped || (isLive(rental) && !!rental.subscriptionEndsAt),
      trailerOut: out,
      deposit: rental.depositPaid ? { amount: rental.depositAmount } : null,
    });
  });
  return { rental: cancelled, emailSent };
}

/** Let the paid period run out, bill no further month, and cancel then (finishScheduledCancellation). */
export async function cancelRentalAtPeriodEnd(id: string, opts: { reason: string }, actor: Actor): Promise<{ rental: Rental; endsAt: Date; emailSent: boolean }> {
  const rental = await requireRental(id);
  if (!isLive(rental)) throw new RefusedError(409, "Only an active rental can be cancelled at the end of its billing period. Cancel it now instead.");
  if (!rental.stripeSubscriptionId) throw new RefusedError(409, "This rental has no monthly billing, so there is no billing period to wait for. Cancel it now instead.");

  let endsAt: Date | null;
  try {
    const stripe = await getUncachableStripeClient();
    let sub = await retrieveLiveSubscription(stripe, rental.stripeSubscriptionId);
    if (!sub) throw new RefusedError(409, "Monthly billing has already ended in Stripe. Cancel the rental now instead.");
    // A renter's own request may have set a later date; that one stands.
    if (!scheduledEnd(sub)) sub = await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true });
    endsAt = scheduledEnd(sub);
  } catch (err) {
    if (err instanceof RefusedError) throw err;
    console.error(`[rental] could not schedule the end of billing for ${id}:`, err);
    throw new RefusedError(502, "Stripe did not accept the change, so the rental was not changed. Try again.");
  }
  if (endsAt && endsAt <= new Date()) throw new RefusedError(409, `Monthly billing already ended on ${endsAt.toISOString().slice(0, 10)}, at the renter's request. Cancel the rental now instead.`);
  if (!endsAt) throw new RefusedError(502, "Stripe gave no end date for this rental's billing. Check the subscription in the Stripe dashboard.");

  const updated = await storage.updateRentalIfSubscription(id, rental.stripeSubscriptionId, {
    cancelWhenBillingEnds: true,
    cancelReason: opts.reason,
    subscriptionCancelRequestedAt: rental.subscriptionCancelRequestedAt ?? new Date(),
    subscriptionEndsAt: endsAt,
  });
  if (!updated) throw new RefusedError(409, `Billing is set to end on ${endsAt.toISOString().slice(0, 10)}, but the rental changed in the meantime. Reload the page and check it.`);

  await log(rental, actor, "rental_cancel_scheduled",
    `Rental set to be cancelled when its billing period ends, ${endsAt.toISOString()}. Reason: ${opts.reason}`,
    { stripeSubscriptionId: rental.stripeSubscriptionId, endsAt: endsAt.toISOString(), reason: opts.reason });
  const emailSent = await emailed(async () => {
    const { letter } = await recipientOf(rental);
    await sendRentalEndingEmail({ ...letter, endsAt: endsAt!, trailerOut: trailerIsOut(rental) });
  });
  return { rental: updated, endsAt, emailSent };
}

/**
 * After a renter's notice Stripe keeps the subscription, without charging, past
 * the date billing ends (noticeSchedule), so its own event comes too late for a
 * rental an admin set to be cancelled on that date. Run daily.
 */
export async function finishDueCancellations(now = new Date()): Promise<void> {
  for (const r of await storage.listRentals()) {
    if (!r.cancelWhenBillingEnds || !isLive(r) || !r.subscriptionEndsAt || r.subscriptionEndsAt > now) continue;
    await finishScheduledCancellation(r.id).catch((err) => console.error(`[rental] could not finish the scheduled cancellation of ${r.id}:`, err));
  }
}

/**
 * Called when Stripe says a rental's subscription has ended. Cancels a rental
 * an admin scheduled for it, unless the trailer is still out: that one stays
 * active until the return, and the admin is told. Safe to repeat.
 */
export async function finishScheduledCancellation(id: string): Promise<void> {
  const rental = await storage.getRental(id);
  if (!rental?.cancelWhenBillingEnds || !isLive(rental)) return;
  if (!trailerIsOut(rental)) {
    await cancelRental(id, { reason: rental.cancelReason ?? "Billing period ended" }, {});
    return;
  }
  await raiseActionRequired({
    rentalId: id,
    actionType: "billing_ended_trailer_out",
    title: "billing ended, trailer still out",
    message: "This rental was set to end with its billing period. Billing has stopped, but the return of the trailer is not confirmed. The rental stays active until it is.",
    dedupeKey: `billing_ended_${rental.subscriptionEndsAt?.toISOString() ?? ""}`,
  });
}

// ── Delete ──────────────────────────────────────────────────────────────────

/** What the database says; deleteRental also asks Stripe. A rental that was ever signed keeps its records. */
export async function isDeletable(rental: Rental): Promise<boolean> {
  return ["pending_agreement", "cancelled"].includes(rental.status)
    && !rental.agreementSignedAt
    && !rental.depositPaid
    && !rental.stripeSubscriptionId
    && !(await storage.hasAuditLog({ entityType: "rental", entityId: rental.id, actionTypes: ["agreement_signed"] }));
}

export async function deleteRental(id: string, actor: Actor): Promise<void> {
  const rental = await requireRental(id);
  if (!(await isDeletable(rental))) {
    throw new RefusedError(409, "Only a rental that was never signed or paid can be deleted. Cancel and archive this one instead; its records are kept.");
  }
  if (rental.stripeCustomerId || rental.stripeDepositIntentId) {
    let everPaid;
    try {
      const stripe = await getUncachableStripeClient();
      everPaid = (await listFirstPayments(stripe, rental)).some((i) => i.status === "succeeded" || i.status === "processing");
      if (!everPaid) await closeOpenFirstPayments(stripe, rental);
    } catch (err) {
      console.error(`[rental] could not check payments before deleting ${id}:`, err);
      throw new RefusedError(502, "Stripe could not confirm that nothing was paid, so the rental was not deleted. Try again.");
    }
    if (everPaid) throw new RefusedError(409, "Stripe has a payment for this rental, so its records are kept. Cancel and archive it instead.");
  }

  const [docs, photos, company, trailer] = await Promise.all([
    storage.getDocuments(undefined, id), storage.getCheckinPhotos(id), storage.getCompany(rental.companyId), storage.getTrailer(rental.trailerId),
  ]);
  const deleted = await db.transaction(async (tx) => {
    const gone = await tx.delete(rentals)
      .where(and(isCurrent(rental), isNull(rentals.agreementSignedAt), eq(rentals.depositPaid, false))).returning({ id: rentals.id });
    if (!gone.length) return false;
    // No foreign keys, so nothing goes by itself. The audit and email logs stay.
    await tx.delete(adminNotes).where(and(eq(adminNotes.entityType, "rental"), eq(adminNotes.entityId, id)));
    await tx.delete(checkinPhotos).where(eq(checkinPhotos.rentalId, id));
    await tx.delete(engineHourEntries).where(eq(engineHourEntries.rentalId, id));
    await tx.delete(documents).where(eq(documents.rentalId, id));
    return true;
  });
  if (!deleted) throw new RefusedError(409, CHANGED_MEANWHILE);

  // An unpaid rental never took its trailer off the site, so there is nothing
  // to free: setting it to available here could publish a unit in the shop.
  for (const stored of [...docs.map((d) => d.url), ...photos.map((p) => p.url), rental.agreementUrl, rental.signatureUrl]) {
    if (stored) await deleteFromCloudinary(stored);
  }
  const { pickupToken: _p, returnToken: _r, agreementUrl: _a, signatureUrl: _s, ...snapshot } = rental;
  await log(rental, actor, "rental_deleted",
    `Rental #${id.slice(-8).toUpperCase()} deleted: ${company?.name ?? rental.companyId}, ${unitName(trailer)}, ${formatCents(rental.monthlyRate)}/mo, ${rental.status.replace(/_/g, " ")}. It was never signed or paid`,
    { rental: snapshot, companyName: company?.name ?? null, trailerVin: trailer?.vin ?? null });
}

// ── Archive ─────────────────────────────────────────────────────────────────

export async function setRentalArchived(id: string, archived: boolean, actor: Actor): Promise<Rental> {
  const rental = await requireRental(id);
  if (archived && !isClosed(rental)) throw new RefusedError(409, "Only a completed or cancelled rental can be archived.");
  if (!!rental.archivedAt === archived) return rental;
  const updated = await storage.updateRentalIfCurrent(rental, { archivedAt: archived ? new Date() : null });
  if (!updated) throw new RefusedError(409, CHANGED_MEANWHILE);
  await log(rental, actor, archived ? "rental_archived" : "rental_unarchived", archived ? "Rental archived: hidden from the main list, nothing removed" : "Rental moved back to the main list");
  return updated;
}

/** Refunds are made in Stripe by hand; this records the outcome and clears the reminder. */
export async function settleDeposit(id: string, note: string, actor: Actor): Promise<Rental> {
  const rental = await requireRental(id);
  if (!isClosed(rental) || !rental.depositPaid) throw new RefusedError(409, "There is no deposit to settle: the rental is still open, or no first payment was recorded.");
  if (rental.depositSettledAt) throw new RefusedError(409, "The deposit is already marked as settled.");
  const updated = await storage.updateRentalIfCurrent(rental, { depositSettledAt: new Date() });
  if (!updated) throw new RefusedError(409, CHANGED_MEANWHILE);
  await log(rental, actor, "deposit_settled",
    `Security deposit${rental.depositAmount != null ? ` of ${formatCents(rental.depositAmount)}` : ""} marked as settled: ${note}`, { note, depositAmount: rental.depositAmount });
  return updated;
}

// ── Applications ────────────────────────────────────────────────────────────

async function requireApplication(id: string): Promise<RentalApplication> {
  const application = await storage.getRentalApplication(id);
  if (!application) throw new RefusedError(404, "Application not found");
  return application;
}

async function logApplication(application: RentalApplication, actor: Actor, actionType: string, description: string, metadata?: Record<string, unknown>) {
  await storage.createAuditLog({
    userId: actor.userId ?? null, actionType, entityType: "rental_application", entityId: application.id,
    description, metadata: metadata ? JSON.stringify(metadata) : null, isAdminEntry: true, ipAddress: actor.ipAddress ?? null,
  }).catch((err) => console.error(`[application] could not write audit entry ${actionType}:`, err));
}

export async function deleteApplication(id: string, actor: Actor): Promise<void> {
  const application = await requireApplication(id);
  if (!DELETABLE_APPLICATION_STATUSES.includes(application.status)) {
    throw new RefusedError(409, "Only a pending or rejected application can be deleted. Archive this one instead.");
  }
  const HAS_RENTAL = "A rental was created from this application, so it is kept. Archive it instead.";
  if ((await storage.listRentalsByApplication(id)).length) throw new RefusedError(409, HAS_RENTAL);
  // Files that became a company's on approval are the company's and stay.
  const files = await storage.getApplicationDocuments(id);
  const deleted = await db.transaction(async (tx) => {
    const gone = await tx.delete(rentalApplications)
      .where(and(eq(rentalApplications.id, id), inArray(rentalApplications.status, DELETABLE_APPLICATION_STATUSES))).returning({ id: rentalApplications.id });
    if (!gone.length) return false;
    await tx.delete(adminNotes).where(and(eq(adminNotes.entityType, "rental_application"), eq(adminNotes.entityId, id)));
    await tx.delete(documents).where(and(eq(documents.applicationId, id), isNull(documents.companyId)));
    return true;
  });
  if (!deleted) throw new RefusedError(409, "The application changed in the meantime. Reload the page.");
  for (const file of files) await deleteFromCloudinary(file.url);
  await logApplication(application, actor, "application_deleted",
    `Application from ${application.companyName} (DOT ${application.dotNumber}) deleted; it was ${application.status.replace(/_/g, " ")} and had no rental`,
    { companyName: application.companyName, dotNumber: application.dotNumber, status: application.status, trailerId: application.trailerId, companyId: application.companyId, submittedAt: application.createdAt });
}

export async function setApplicationArchived(id: string, archived: boolean, actor: Actor): Promise<RentalApplication> {
  const application = await requireApplication(id);
  if (archived) {
    if (["pending", "needs_info"].includes(application.status)) throw new RefusedError(409, "This application is still waiting for an answer. Approve or reject it, or delete it.");
    if ((await storage.listRentalsByApplication(id)).some((r) => !isClosed(r))) {
      throw new RefusedError(409, "This application has an open rental. Complete or cancel the rental first.");
    }
  }
  if (!!application.archivedAt === archived) return application;
  const updated = await storage.updateRentalApplication(id, { archivedAt: archived ? new Date() : null });
  await logApplication(application, actor, archived ? "application_archived" : "application_unarchived", archived ? "Application archived: hidden from the main list, nothing removed" : "Application moved back to the main list");
  return updated ?? application;
}

// ── Documents approved: rental and agreement in one step ────────────────────

export interface DocumentsApproval extends Omit<NewRental, "companyId" | "applicationId" | "trailerId"> {
  /** The submission on the admin's screen; the renter may have replaced a file since. */
  docsSubmittedAt: Date;
  trailerId?: string;
}

export async function approveDocuments(applicationId: string, input: DocumentsApproval, actor: Actor): Promise<{ rental: Rental; created: boolean; emailSent: boolean | null }> {
  const { docsSubmittedAt, trailerId, ...terms } = input;
  const application = await requireApplication(applicationId);
  if (application.status !== "approved" || !application.companyId) throw new RefusedError(409, "Approve the application first.");
  const company = await storage.getCompany(application.companyId);
  if (!company) throw new RefusedError(404, "Company not found");
  const DOCS_CHANGED = "The renter's documents changed since you opened this page. Reload it and look at them again.";
  if (company.docsStatus !== "submitted" || company.docsSubmittedAt?.getTime() !== docsSubmittedAt.getTime()) throw new RefusedError(409, DOCS_CHANGED);

  // A rental that already exists for this application is used, so a second click makes no second one.
  const existing = (await storage.listRentalsByApplication(applicationId)).find((r) => !isClosed(r));
  const rental = existing ?? await createRentalForAdmin({ ...terms, applicationId, companyId: company.id, trailerId: trailerId ?? application.trailerId }, actor);

  if (!(await storage.markDocsReviewedIf(company.id, docsSubmittedAt))) {
    throw new RefusedError(409, `${DOCS_CHANGED}${existing ? "" : " The rental was created, but its agreement was not sent."}`);
  }
  await storage.createAuditLog({
    userId: actor.userId ?? null, actionType: "documents_reviewed_by_admin", entityType: "company", entityId: company.id,
    description: `Documents approved for rental #${rental.id.slice(-8).toUpperCase()}`, metadata: JSON.stringify({ rentalId: rental.id, applicationId }), isAdminEntry: true, ipAddress: actor.ipAddress ?? null,
  }).catch((err) => console.error("[rental] could not log the document review:", err));

  const emailSent = rental.status === "pending_agreement" ? await emailed(() => sendAgreement(rental, actor)) : null;
  return { rental: (await storage.getRental(rental.id)) ?? rental, created: !existing, emailSent };
}
