/**
 * What an admin can do to a rental: create it, send its agreement, edit it,
 * cancel it, delete it. The routes only parse the request; every rule is here
 * or in shared/rental-rules.ts.
 *
 * Every change is conditional on the status and agreement version that were
 * read (storage.updateRentalIfCurrent), because a renter may be signing or
 * paying at that moment.
 */

import { and, eq, isNotNull, isNull, inArray, lte, ne, notInArray } from "drizzle-orm";
import {
  adminNotes, checkinPhotos, documents, engineHourEntries, rentalApplications, rentals, trailers,
  type InsertDocument, type Rental, type RentalApplication, type Trailer,
} from "@shared/schema";
import { RESERVE_REMINDER_HOURS, SERVICE_PLAN, firstPaymentDueCents, formatCents, reservedUntilFrom } from "@shared/pricing";
import {
  CLOSED_STATUSES, DELETABLE_APPLICATION_STATUSES, NO_PENDING_PRICE, beforePickup, canBeSigned, hasPendingPrice, holdHasLapsed, isClosed, isLive, needsNewSignature, neverPickedUp,
  noticeAt, pickupUnrecorded, raisesPrice, rateNeedsReason, reserveReminderDue, reserveState, returnScan, startedByPickup, termsEffect, termsToSign, trailerIsOut,
  type TermsEffect,
} from "@shared/rental-rules";
import { refundDue } from "@shared/refund-rules";
import { firstRenewalAt, noticeEndsAt, subscriptionTrialEnd } from "@shared/renewal";
import { formatUnitLabel } from "@shared/trailer-format";
import { raiseActionRequired } from "./action-required";
import { deleteFromCloudinary } from "./cloudinary";
import { db } from "./db";
import { finalizeDepositPayment } from "./deposit-service";
import {
  sendAgreementChangeEmail, sendAgreementRequestEmail, sendCancelRequestEmails, sendHoldExtendedEmail, sendHoldLapsedEmails, sendHoldReminderEmail,
  sendNoticeReceivedEmails, sendPaymentLinkEmail, sendRentalCancelledEmail, sendRentalEndingEmail, sendReturnConfirmedEmails, sendReturnReportedEmails, trailerFields,
} from "./email-service";
import { closeOpenFirstPayments, listFirstPayments, paymentFromIntent } from "./first-payment";
import { refundCancelled, type RefundResult } from "./refunds";
import { flagDepositRefund, stopBilling, stopBillingOnClose, type Actor } from "./rental-closeout";
import { closeReservePage } from "./reservation";
import { isCurrent, storage, type UpdateRental } from "./storage";
import { getUncachableStripeClient } from "./stripeClient";
import {
  changeSubscriptionPrices, createMonthlySubscription, expireOpenCheckoutSessions, findLiveSubscriptionForRental, retrieveLiveSubscription, scheduledEnd,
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

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Take the trailer for one rental, inside the transaction that writes it. The
 * lock on the trailer's row makes two admins wait for each other, so the rule
 * holds without the unique index, which a database can lack (schema-sync.ts).
 */
async function holdTrailer(tx: Tx, trailerId: string, forRentalId?: string): Promise<void> {
  const [trailer] = await tx.select({ status: trailers.status }).from(trailers).where(eq(trailers.id, trailerId)).for("update");
  if (trailer?.status !== "available") throw new RefusedError(409, "This trailer was just taken off the available list. Choose another one.");
  const [other] = await tx.select({ id: rentals.id }).from(rentals).where(and(
    eq(rentals.trailerId, trailerId),
    notInArray(rentals.status, [...CLOSED_STATUSES]),
    forRentalId ? ne(rentals.id, forRentalId) : undefined,
  )).limit(1);
  if (other) throw new RefusedError(409, DOUBLE_BOOKED);
}

/** A trailer that can be promised to a renter. */
async function requireFreeTrailer(id: string): Promise<Trailer> {
  const trailer = await storage.getTrailer(id);
  if (!trailer) throw new RefusedError(404, "Trailer not found");
  const holder = await storage.getOpenRentalForTrailer(id);
  if (holder) await lapseIfDue(holder);
  if (trailer.status !== "available") throw new RefusedError(409, `This trailer is not available (status: ${trailer.status}). Choose another one.`);
  // Its status stays "available" until the first payment; the open rental is what holds it.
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
    rental = await db.transaction(async (tx) => {
      await holdTrailer(tx, trailerId);
      const [row] = await tx.insert(rentals).values({
        applicationId: applicationId ?? null,
        trailerId,
        companyId,
        monthlyRate,
        servicePlanMonthly: planCents,
        status: "pending_agreement",
        depositPaid: false,
      }).returning();
      return row;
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
    const { monthlyRate, servicePlanMonthly } = termsToSign(rental);
    await sendAgreementChangeEmail({
      ...letter,
      monthlyRate,
      servicePlanMonthly,
      billing: opts.billing,
      waitsFrom: hasPendingPrice(rental) ? rental : null,
    });
  } else {
    await sendAgreementRequestEmail({
      ...letter,
      companyName: company.name,
      monthlyRate: rental.monthlyRate,
      servicePlanMonthly: rental.servicePlanMonthly,
      reserveFeeAmount: rental.reserveFeeAmount,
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
  await sendPaymentLinkEmail({ ...letter, monthlyRate: rental.monthlyRate, servicePlanMonthly: rental.servicePlanMonthly, reserveFeeAmount: rental.reserveFeeAmount });
  await log(rental, actor, "payment_link_sent", `Link to the first payment of ${formatCents(firstPaymentDueCents(rental))} sent to ${company.email}`);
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
 * its status and dates, and its earlier signed copy is kept with it. A higher
 * price that waited for this signature applies from here on, and Stripe bills it
 * from the next billing date: if Stripe refuses, nothing is signed. Returns
 * undefined when the rental changed, or was signed, in the meantime.
 */
export async function recordSignature(rental: Rental, signed: {
  signedAt: Date; signedByName: string; agreementUrl: string | null; signatureUrl: string | null; pickupDate: Date | null;
}, actor: Actor): Promise<Rental | undefined> {
  const amendment = needsNewSignature(rental);
  const newPrice = amendment && hasPendingPrice(rental);
  // An open payment page asks for the old amount.
  if (newPrice && !rental.depositPaid && (rental.stripeCustomerId || rental.stripeDepositIntentId)) await requireNoPayment(rental);
  // Our change of terms kept the renter from paying, so a reserved trailer is held for the full time again.
  const holdUntil = !amendment && reserveState(rental) !== "none" && rental.reservedUntil ? reservedUntilFrom(signed.signedAt) : null;
  let billing: Awaited<ReturnType<typeof changeBilling>>;
  const signedRow = await db.transaction(async (tx) => {
    const [row] = await tx.update(rentals).set({
      agreementSignedAt: signed.signedAt,
      signedByName: signed.signedByName,
      agreementUrl: signed.agreementUrl,
      signatureUrl: signed.signatureUrl,
      ...(amendment
        ? {
            agreementResignRequestedAt: null,
            ...(newPrice ? { monthlyRate: termsToSign(rental).monthlyRate, servicePlanMonthly: termsToSign(rental).servicePlanMonthly, ...NO_PENDING_PRICE } : {}),
          }
        : { status: "pending_payment", pickupDate: signed.pickupDate, ...(holdUntil && holdUntil > rental.reservedUntil! ? { reservedUntil: holdUntil, reserveReminderSentAt: null } : {}) }),
    }).where(and(isCurrent(rental), amendment ? isNotNull(rentals.agreementResignRequestedAt) : undefined)).returning();
    if (!row) return undefined;
    const earlier = amendment ? signedCopies(rental, null) : [];
    if (earlier.length) await tx.insert(documents).values(earlier);
    // Last, as in editRental.
    if (newPrice) billing = await changeBilling(row, false);
    return row;
  });
  if (signedRow && signedRow.reservedUntil?.getTime() !== rental.reservedUntil?.getTime()) {
    await log(rental, actor, "reserve_extended", `The renter signed the changed agreement, so the trailer is held for them until ${signedRow.reservedUntil!.toISOString()}`,
      { before: { reservedUntil: rental.reservedUntil }, after: { reservedUntil: signedRow.reservedUntil } });
  }
  if (signedRow && newPrice) {
    await log(rental, actor, "pending_rate_applied",
      `The renter signed the new price: ${priceText(rental)} to ${priceText(signedRow)}`
        + (billing ? `. Stripe bills it from the next billing date${billing.nextChargeAt ? `, ${billing.nextChargeAt.toISOString().slice(0, 10)}` : ""}` : ""),
      {
        before: { monthlyRate: rental.monthlyRate, servicePlanMonthly: rental.servicePlanMonthly },
        after: { monthlyRate: signedRow.monthlyRate, servicePlanMonthly: signedRow.servicePlanMonthly },
        agreementVersion: rental.agreementVersion,
        ...(billing ? { stripeSubscriptionId: billing.subscriptionId } : {}),
      });
  }
  return signedRow;
}

function priceText(r: Pick<Rental, "monthlyRate" | "servicePlanMonthly">): string {
  return `${formatCents(r.monthlyRate)}/mo${r.servicePlanMonthly > 0 ? ` plus ${SERVICE_PLAN.name} ${formatCents(r.servicePlanMonthly)}/mo` : ""}`;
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
  /** The new price is saved but not billed until the renter signs. */
  priceWaits: boolean;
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
  // Compared with the latest agreement, whose price may still wait for a signature.
  const terms = termsToSign(rental);
  const price = {
    monthlyRate: edit.monthlyRate ?? terms.monthlyRate,
    servicePlanMonthly: edit.servicePlan === undefined || edit.servicePlan === terms.servicePlanMonthly > 0
      ? terms.servicePlanMonthly
      : edit.servicePlan ? SERVICE_PLAN.monthlyCents : 0,
  };
  if (edit.trailerId !== undefined && edit.trailerId !== rental.trailerId) change.trailerId = edit.trailerId;

  const rateChanged = price.monthlyRate !== terms.monthlyRate;
  const planChanged = price.servicePlanMonthly !== terms.servicePlanMonthly;
  const trailerChanged = change.trailerId !== undefined;
  const priceChanged = rateChanged || planChanged;
  const termsChanged = priceChanged || trailerChanged;
  const effect = termsChanged ? termsEffect(rental) : "none";
  // On an active rental a higher price is only written down; the signature
  // applies it (recordSignature). A lower one applies now, and ends any raise
  // that was waiting.
  const priceWaits = effect === "amend" && priceChanged && raisesPrice(rental, price);
  if (priceChanged) {
    if (priceWaits) {
      Object.assign(change, { pendingMonthlyRate: price.monthlyRate, pendingServicePlanMonthly: price.servicePlanMonthly } satisfies UpdateRental);
    } else {
      if (price.monthlyRate !== rental.monthlyRate) change.monthlyRate = price.monthlyRate;
      if (price.servicePlanMonthly !== rental.servicePlanMonthly) change.servicePlanMonthly = price.servicePlanMonthly;
      if (hasPendingPrice(rental)) Object.assign(change, NO_PENDING_PRICE);
    }
  }
  const billedPriceChanged = change.monthlyRate !== undefined || change.servicePlanMonthly !== undefined;

  // ── Whether it is allowed ───────────────────────────────────────────────
  if (Object.keys(change).length === 0 && !edit.note) throw new RefusedError(400, "Nothing was changed.");
  if (isClosed(rental) && Object.keys(change).length > 0) throw new RefusedError(409, `This rental is ${rental.status}. Only notes can be added.`);
  if (change.startDate !== undefined && rental.stripeSubscriptionId) {
    throw new RefusedError(409, "The start date cannot change once monthly billing is set up: Stripe keeps its own billing dates.");
  }
  const start = change.startDate !== undefined ? change.startDate : rental.startDate;
  const end = change.endDate !== undefined ? change.endDate : rental.endDate;
  if (edit.prorate && priceWaits) {
    throw new RefusedError(400, "A higher price starts with the first bill after the renter signs, so it cannot be prorated for the current month.");
  }
  if (change.startDate && neverPickedUp(rental)) {
    throw new RefusedError(409, "The start date is set by the pickup: the 30 days the first payment covers, and monthly billing after them, count from it.");
  }
  if (change.startDate === null && trailerIsOut(rental)) {
    throw new RefusedError(400, "The start date cannot be removed: the first payment covers 30 days from it, and monthly billing starts after them.");
  }
  // An older rental whose trailer turns out to be at the yard starts over: billing that was stopped for it begins with the pickup.
  if (change.startDate === null && pickupUnrecorded(rental)) Object.assign(change, { subscriptionEndsAt: null, subscriptionCancelRequestedAt: null } satisfies UpdateRental);
  if (start && end && end < start) throw new RefusedError(400, "The return date is before the start date.");

  const newTrailer = change.trailerId ? await requireFreeTrailer(change.trailerId) : undefined;
  const oldTrailer = await storage.getTrailer(rental.trailerId);
  const listPrice = (newTrailer ?? oldTrailer)?.priceMonthly;
  if (listPrice !== undefined) {
    requireRateReason({ rate: price.monthlyRate, listPrice, rateChanged, trailerChanged }, edit.rateReason);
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
      Object.assign(change, { trailerSwappedAt: new Date(), pickupConfirmedAt: null, returnReportedAt: null, returnReportedBy: null, status: "active" } satisfies UpdateRental);
    }
  }

  let billing: { subscriptionId: string; nextChargeAt: Date | null; prorated: boolean } | undefined;
  let updated = rental;
  if (Object.keys(change).length > 0) {
    try {
      updated = await db.transaction(async (tx) => {
        if (newTrailer) await holdTrailer(tx, newTrailer.id, id);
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
          // Not one an admin took out of service meanwhile.
          await tx.update(trailers).set({ status: oldTrailerTo! }).where(and(eq(trailers.id, rental.trailerId), oldTrailerTo === "available" ? eq(trailers.status, "rented") : inArray(trailers.status, ["rented", "available"])));
        }
        // Last, inside the transaction: if Stripe refuses, everything above is undone.
        if (effect === "amend" && billedPriceChanged) billing = await changeBilling(row, !!edit.prorate);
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
  return { rental: (await storage.getRental(id)) ?? updated, effect, emailSent, priceWaits };

  async function logEdit() {
    const fields = Object.keys(change) as (keyof UpdateRental)[];
    const pick = (row: Rental) => Object.fromEntries(fields
      // Where the files are stored stays out of the log; the copies are under the rental's documents.
      .filter((f) => f !== "agreementUrl" && f !== "signatureUrl")
      .map((f) => [f, row[f] ?? null]));
    const said: string[] = [];
    if (rateChanged) said.push(`rate ${formatCents(terms.monthlyRate)} to ${formatCents(price.monthlyRate)}`);
    if (planChanged) said.push(`${SERVICE_PLAN.name} ${price.servicePlanMonthly > 0 ? `added at ${formatCents(price.servicePlanMonthly)}` : "removed"}`);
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
        + (priceWaits ? `. Pending renter signature: billing stays at ${priceText(rental)} until it is signed` : "")
        + (billing ? `. Stripe bills the new amount from the next billing date${billing.prorated ? ", with proration for the current month" : ", without proration"}` : "")
        + (edit.rateReason && listPrice !== undefined && price.monthlyRate !== listPrice ? `. Reason for the rate: ${edit.rateReason}` : ""),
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
  if (!settled) return closeReservePage(rental).catch((err) => {
    console.error(`[rental] could not close the reserve page of ${rental.id}:`, err);
    throw new RefusedError(502, "Stripe could not close the renter's open payment, so the rental was not changed. Try again.");
  });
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

export interface CancelOptions {
  reason: string;
  archive?: boolean;
  /** We are the ones cancelling, so the reserve fee goes back as well. */
  refundReserveFee?: boolean;
  /** The hold ran out: only while it still has, since an admin can extend it at this moment. */
  holdLapsed?: Date;
}

/**
 * Before the pickup this is also the refund: when an admin cancels, everything
 * the renter paid goes back at once (refundCancelled), except a reserve fee.
 */
export async function cancelRental(id: string, opts: CancelOptions, actor: Actor): Promise<{ rental: Rental; emailSent: boolean | null; refund: RefundResult | null; reserveFeeRefund: RefundResult | null }> {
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
      ...NO_PENDING_PRICE,
      ...(opts.archive ? { archivedAt: now } : {}),
      // An older rental set to "in use" by hand has no pickup time, and the return page needs to know it is out.
      ...(out && !rental.pickupConfirmedAt ? { pickupConfirmedAt: rental.pickupDate ?? now, pickedUpAt: rental.pickedUpAt ?? rental.pickupDate ?? now } : {}),
      ...(opts.holdLapsed ? { reserveLapsedAt: opts.holdLapsed } : {}),
    }).where(and(
      eq(rentals.id, id), eq(rentals.status, rental.status), eq(rentals.trailerId, rental.trailerId),
      // Whether it was paid or picked up decides what is refunded, so neither may have changed since.
      eq(rentals.depositPaid, rental.depositPaid), rental.pickedUpAt ? undefined : isNull(rentals.pickedUpAt),
      opts.holdLapsed ? lte(rentals.reservedUntil, opts.holdLapsed) : undefined,
    )).returning();
    // In the same step, so the choice is not lost when the refund below fails. A fee paid in the last second counts.
    if (row && opts.refundReserveFee && row.reserveFeeAmount != null && neverPickedUp(row)) {
      await tx.update(rentals).set({ reserveFeeRefundDueAt: now }).where(eq(rentals.id, id));
      row.reserveFeeRefundDueAt = now;
    }
    // A trailer is marked rented once a rental is active; before that only the
    // open rental holds it, and closing that is enough. One the renter still has stays "rented" until its return is confirmed.
    if (row && isLive(rental) && !out) {
      await tx.update(trailers).set({ status: "available" }).where(and(eq(trailers.id, rental.trailerId), eq(trailers.status, "rented")));
    }
    return row;
  });
  if (!cancelled) {
    throw new RefusedError(409, `This rental changed while it was being cancelled, so it is not cancelled yet.${stopped ? " Its monthly billing has already been stopped." : ""} Reload the page and try again.`);
  }

  await log(rental, actor, opts.holdLapsed ? "reserve_lapsed" : "rental_cancelled",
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
  // Money leaves only when a person cancels. A cancellation that was scheduled is flagged.
  const refunds = actor.isAdminEntry ? await refundCancelled(cancelled, actor) : null;
  const refund = refunds?.firstPayment ?? null, reserveFeeRefund = refunds?.reserveFee ?? null;
  if (!refund) await flagDepositRefund(cancelled, actor);

  // A renter who was never sent the agreement has not heard of this rental.
  if (rental.status === "pending_agreement" && !rental.agreementSentAt) return { rental: cancelled, emailSent: null, refund, reserveFeeRefund };
  const emailSent = await emailed(async () => {
    const { company, letter } = await recipientOf(rental);
    if (opts.holdLapsed) {
      await sendHoldLapsedEmails({ ...letter, companyName: company.name, reserveFeeAmount: cancelled.reserveFeeAmount ?? 0, reservedUntil: cancelled.reservedUntil! });
      return;
    }
    await sendRentalCancelledEmail({
      ...letter,
      billingStopped: stopped || (isLive(rental) && !!rental.subscriptionEndsAt),
      trailerOut: out,
      deposit: rental.depositPaid ? { amount: rental.depositAmount } : null,
      fullRefund: refund ?? (rental.depositPaid && neverPickedUp(cancelled) ? { state: "by_hand", amount: refundDue(rental) } : null),
      reserveFee: cancelled.reserveFeeAmount != null && neverPickedUp(cancelled) ? { amount: cancelled.reserveFeeAmount, refund: reserveFeeRefund } : null,
    });
  });
  return { rental: (await storage.getRental(id)) ?? cancelled, emailSent, refund, reserveFeeRefund };
}

/** A refund of a cancellation before pickup did not go through; try again whatever is still owed. */
export async function retryCancelRefund(id: string, actor: Actor): Promise<{ rental: Rental; refund: RefundResult | null; reserveFeeRefund: RefundResult | null }> {
  const rental = await requireRental(id);
  const { firstPayment, reserveFee } = await refundCancelled(rental, actor);
  if (!firstPayment && !reserveFee) throw new RefusedError(409, "There is nothing to refund on this rental.");
  return { rental: (await storage.getRental(id)) ?? rental, refund: firstPayment, reserveFeeRefund: reserveFee };
}

// ── The renter asks to cancel before the pickup ─────────────────────────────

/** Recorded, and the yard is told. Nothing else changes until an admin cancels. Safe to repeat. */
export async function requestCancellation(rental: Rental, note: string | null, renter: { username: string }, actor: Actor): Promise<{ requestedAt: Date; repeated: boolean }> {
  if (!beforePickup(rental)) {
    throw new RefusedError(409, isClosed(rental) ? `This rental is already ${rental.status}.` : "This rental has started, so it ends with 30 days' notice. Give notice from your dashboard.");
  }
  if (rental.cancelRequestedAt) return { requestedAt: rental.cancelRequestedAt, repeated: true };
  const now = new Date();
  const [row] = await db.update(rentals).set({ cancelRequestedAt: now, cancelRequestNote: note })
    .where(and(eq(rentals.id, rental.id), eq(rentals.status, rental.status), isNull(rentals.pickedUpAt), isNull(rentals.cancelRequestedAt))).returning();
  if (!row) {
    const again = await storage.getRental(rental.id);
    if (again?.cancelRequestedAt && beforePickup(again)) return { requestedAt: again.cancelRequestedAt, repeated: true };
    throw new RefusedError(409, "This rental was just changed. Reload the page and try again.");
  }
  await log(rental, actor, "cancel_requested_by_renter", "Renter asked to cancel the rental before pickup. It stays as it is until an admin cancels it", { status: rental.status, note });
  await emailed(async () => {
    const { company, letter } = await recipientOf(rental);
    await sendCancelRequestEmails({ ...letter, companyName: company.name, alsoTo: renter.username, note, paid: rental.depositPaid, reserveFeeAmount: rental.reserveFeeAmount });
  });
  return { requestedAt: now, repeated: false };
}

/** The renter keeps the rental after all. */
export async function clearCancelRequest(id: string, actor: Actor): Promise<Rental> {
  const rental = await requireRental(id);
  if (!rental.cancelRequestedAt || isClosed(rental)) throw new RefusedError(409, "There is no request to cancel waiting on this rental.");
  const updated = await storage.updateRentalIfCurrent(rental, { cancelRequestedAt: null, cancelRequestNote: null });
  if (!updated) throw new RefusedError(409, CHANGED_MEANWHILE);
  await log(rental, actor, "cancel_request_cleared", "Admin cleared the renter's request to cancel. The rental goes on",
    { cancelRequestedAt: rental.cancelRequestedAt, note: rental.cancelRequestNote });
  return updated;
}

// ── A reserved trailer ──────────────────────────────────────────────────────
// The hold ends by itself: enforceHolds runs every few minutes (server/index.ts),
// and whoever is about to act on a reserved rental asks lapseIfDue first, so a
// late run changes nothing for them. Every step is a compare-and-set.

/**
 * The rental as it stands now. When its hold has run out it is cancelled, the
 * trailer is free and the fee is kept. A payment Stripe already has comes first:
 * it is recorded, and one still processing is waited for. When Stripe cannot be
 * asked nothing changes, and the next run tries again.
 */
export async function lapseIfDue(rental: Rental, now = new Date()): Promise<Rental> {
  if (!holdHasLapsed(rental, now)) return rental;
  try {
    const settled = await closeOpenFirstPayments(await getUncachableStripeClient(), rental);
    if (settled?.status === "succeeded") await finalizeDepositPayment({ rentalId: rental.id, ...paymentFromIntent(settled), triggeredBy: "webhook" });
    if (!settled) await cancelRental(rental.id, { reason: "The reserve hold ran out before the first payment was completed", holdLapsed: now }, {});
  } catch (err) {
    console.error(`[reserve] ${rental.id}: the hold is over but could not be ended:`, err instanceof RefusedError ? err.message : err);
  }
  return (await storage.getRental(rental.id)) ?? rental;
}

/** End the holds that ran out, and remind the renters whose hold is about to. */
export async function enforceHolds(now = new Date()): Promise<void> {
  const reserved = await db.select().from(rentals).where(and(eq(rentals.status, "pending_payment"), isNotNull(rentals.reservedUntil)));
  for (const rental of reserved) {
    if (!reserveReminderDue(rental, now)) {
      await lapseIfDue(rental, now);
      continue;
    }
    const [mine] = await db.update(rentals).set({ reserveReminderSentAt: now })
      .where(and(eq(rentals.id, rental.id), eq(rentals.status, rental.status), isNull(rentals.reserveReminderSentAt))).returning();
    if (!mine) continue;
    const sent = await emailed(async () => sendHoldReminderEmail({ ...(await recipientOf(mine)).letter, ...holdLetter(mine) }));
    await log(mine, {}, "reserve_reminder_sent", `${sent ? "Reminded the renter" : "The reminder to the renter could not be sent"}: the trailer is held until ${mine.reservedUntil!.toISOString()}`);
  }
}

const holdLetter = (r: Rental) => ({ monthlyRate: r.monthlyRate, servicePlanMonthly: r.servicePlanMonthly, reserveFeeAmount: r.reserveFeeAmount, reservedUntil: r.reservedUntil! });

/** More time for a renter who reserved, counted from the deadline, or from now when that has passed. */
export async function extendHold(id: string, opts: { hours: number; reason: string }, actor: Actor): Promise<{ rental: Rental; emailSent: boolean }> {
  const rental = await requireRental(id);
  const state = reserveState(rental);
  if (state !== "held" && state !== "ended") throw new RefusedError(409, "This rental has no reservation to extend.");
  const now = new Date();
  const from = rental.reservedUntil!;
  const until = new Date(Math.max(from.getTime(), now.getTime()) + opts.hours * 60 * 60 * 1000);
  const remindAgain = until.getTime() - now.getTime() > RESERVE_REMINDER_HOURS * 60 * 60 * 1000;
  const [updated] = await db.update(rentals).set({ reservedUntil: until, reserveReminderSentAt: remindAgain ? null : now })
    .where(and(isCurrent(rental), eq(rentals.depositPaid, false), eq(rentals.reservedUntil, from))).returning();
  if (!updated) throw new RefusedError(409, CHANGED_MEANWHILE);
  await log(rental, actor, "reserve_extended", `Reservation extended by ${opts.hours} hours, to ${until.toISOString()}. Reason: ${opts.reason}`,
    { before: { reservedUntil: from }, after: { reservedUntil: until }, hours: opts.hours, reason: opts.reason });
  const emailSent = await emailed(async () => sendHoldExtendedEmail({ ...(await recipientOf(updated)).letter, ...holdLetter(updated) }));
  return { rental: updated, emailSent };
}

/** Let the paid period run out, bill no further month, and cancel then (finishScheduledCancellation). */
export async function cancelRentalAtPeriodEnd(id: string, opts: { reason: string }, actor: Actor): Promise<{ rental: Rental; endsAt: Date; emailSent: boolean }> {
  const rental = await requireRental(id);
  if (beforePickup(rental)) throw new RefusedError(409, "The trailer was not picked up, so there is no paid period to run out. Cancel the rental now: everything paid is refunded.");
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
    if (!isLive(r)) continue;
    const endsAt = noticeRunsOut(r);
    if (!endsAt || endsAt > now) continue;
    await finishScheduledCancellation(r.id).catch((err) => console.error(`[rental] could not finish the scheduled cancellation of ${r.id}:`, err));
  }
}

/** The day an admin's scheduled end or the renter's notice takes effect. Null when neither was given. */
function noticeRunsOut(r: Rental): Date | null {
  if (r.subscriptionEndsAt && (r.cancelWhenBillingEnds || r.subscriptionCancelRequestedAt)) return r.subscriptionEndsAt;
  return r.noticeGivenAt && noticeEndsAt(r.noticeGivenAt);
}

/**
 * Called when Stripe says a rental's subscription has ended, and daily for ends
 * that have passed. Cancels a rental an admin scheduled for it, unless the
 * trailer is still out: that one stays active until the return, and the admin is
 * told, as for a renter who keeps the trailer past their own notice: nothing
 * bills them any more. Safe to repeat.
 */
export async function finishScheduledCancellation(id: string): Promise<void> {
  const rental = await storage.getRental(id);
  if (!rental || !isLive(rental) || !noticeRunsOut(rental)) return;
  if (!trailerIsOut(rental)) {
    if (!rental.cancelWhenBillingEnds) return; // the renter's notice; an admin closes it from the queue
    await cancelRental(id, { reason: rental.cancelReason ?? "Billing period ended" }, {});
    return;
  }
  await raiseActionRequired({
    rentalId: id,
    actionType: "billing_ended_trailer_out",
    title: "billing ended, trailer still out",
    message: `${rental.cancelWhenBillingEnds ? "This rental was set to end with its billing period." : "The renter's notice has run out."} No more rent is billed, but the return of the trailer is not confirmed. The rental stays active until it is.`,
    // The recorded end moves when Stripe reports the actual one; the notice does not.
    dedupeKey: `billing_ended_${(noticeAt(rental) ?? rental.subscriptionEndsAt)?.toISOString() ?? ""}`,
  });
}

// ── Pickup ──────────────────────────────────────────────────────────────────

/**
 * What a confirmed pickup writes. THE one place that starts the 30 days the
 * first payment covers: they count from the first pickup. A later one (after a
 * trailer swap) finds the date set and leaves it, and so does a date an admin
 * entered by hand, or one from before 2026-12-23, when they ran from the payment.
 */
export function pickupChange(rental: Rental, now: Date): UpdateRental {
  const at = rental.pickupConfirmedAt ?? now;
  return {
    status: "active_in_use", pickupConfirmedAt: at, pickedUpAt: rental.pickedUpAt ?? at, ...(rental.startDate ? {} : { startDate: at }),
    // They took the trailer after all.
    cancelRequestedAt: null, cancelRequestNote: null,
  };
}

/**
 * An admin set the rental to "in use" by mistake. The 30 days have not started,
 * so monthly billing that counts from that pickup is stopped; the next pickup
 * starts it again under the same consent. An earlier trailer's pickup stands.
 */
export async function undoPickup(rental: Rental, actor: Actor): Promise<UpdateRental> {
  const { pickedUpAt, pickupConfirmedAt, startDate } = rental;
  if (pickedUpAt && pickupConfirmedAt && pickedUpAt < pickupConfirmedAt) return { pickupConfirmedAt: null };
  if (startDate && firstRenewalAt(startDate) <= new Date()) {
    throw new RefusedError(409, "The first 30 days of this rental are over, so its pickup cannot be taken back. Confirm the return of the trailer, or cancel the rental.");
  }
  const undone: UpdateRental = { pickupConfirmedAt: null, pickedUpAt: null };
  // Dates and billing from before 2026-12-23 count from the payment, whatever the pickup, and a date an admin entered stands.
  if (!startedByPickup(rental)) return undone;
  try {
    await stopBilling(rental, "pickup taken back by an admin", actor);
  } catch (err) {
    console.error(`[rental] could not stop billing for ${rental.id}:`, err);
    throw new RefusedError(502, "Stripe did not confirm that monthly billing has stopped, so the rental was not changed. Try again.");
  }
  return {
    ...undone, startDate: null, renewalConsentAt: rental.renewalConsentAt, renewalTermsVersion: rental.renewalTermsVersion,
    ...(rental.stripeSubscriptionId ? { subscriptionEndsAt: null, subscriptionCancelRequestedAt: null } : {}),
  };
}

/**
 * Monthly billing for a rental just picked up, when the renter agreed to it with
 * the first payment. The pickup stands whatever Stripe says; a failure is
 * flagged and the admin can retry from the rental page. Returns the first charge.
 */
export async function startBillingAtPickup(id: string, actor: Actor): Promise<{ started: boolean; firstChargeAt: Date | null }> {
  const rental = await storage.getRental(id);
  if (!rental || !isLive(rental)) return { started: false, firstChargeAt: null };
  const firstChargeAt = subscriptionTrialEnd(rental.startDate);
  if (rental.stripeSubscriptionId) return { started: true, firstChargeAt };
  if (!rental.depositPaid || !rental.renewalConsentAt || !rental.stripeCustomerId || rental.monthlyRate <= 0) return { started: false, firstChargeAt: null };
  try {
    const { subscriptionId } = await createMonthlySubscription(await getUncachableStripeClient(), rental, rental.stripeCustomerId);
    await log(rental, actor, "subscription_created_at_pickup",
      `Monthly subscription ${subscriptionId} created at pickup${firstChargeAt ? `; first charge ${firstChargeAt.toISOString().slice(0, 10)}` : ""}`,
      { stripeSubscriptionId: subscriptionId, firstChargeAt });
    return { started: true, firstChargeAt };
  } catch (err) {
    console.error(`[rental] could not start billing at pickup for ${id}:`, err);
    if ((await storage.getRental(id))?.stripeSubscriptionId) return { started: true, firstChargeAt }; // another caller did
    await raiseActionRequired({
      rentalId: id,
      actionType: "subscription_creation_failed",
      title: "monthly billing did not start",
      message: "The trailer was picked up, but Stripe did not create the monthly subscription. Use Create Monthly Subscription on the rental page to try again.",
      dedupeKey: "at_pickup",
      userId: actor.userId,
      ipAddress: actor.ipAddress,
    });
    return { started: false, firstChargeAt: null };
  }
}

// ── Notice and return ───────────────────────────────────────────────────────
// A renter can say they want to end the rental, and that the trailer is back.
// Neither ends anything: only confirmReturn, an admin's action, does.

/** Notice for a rental without monthly billing; with it, the route schedules the subscription's end. Safe to repeat. */
export async function recordNotice(rental: Rental, renter: { id: string; username: string; firstName: string; lastName: string }, actor: Actor): Promise<{ endsAt: Date; repeated: boolean }> {
  const given = noticeAt(rental);
  if (given) return { endsAt: rental.subscriptionEndsAt ?? noticeEndsAt(given), repeated: true };
  const now = new Date();
  const endsAt = noticeEndsAt(now);
  const [row] = await db.update(rentals).set({ noticeGivenAt: now })
    .where(and(eq(rentals.id, rental.id), eq(rentals.status, rental.status), isNull(rentals.noticeGivenAt), isNull(rentals.stripeSubscriptionId))).returning();
  if (!row) throw new RefusedError(409, "This rental was just changed. Reload the page and try again.");
  await log(rental, actor, "return_notice_given",
    `Renter gave notice to end the rental; 30 days run out ${endsAt.toISOString()}. It has no monthly billing to stop. The rental stays open until an admin closes it`,
    { noticeGivenAt: now, endsAt });
  await emailed(async () => {
    const { company, letter } = await recipientOf(rental);
    await sendNoticeReceivedEmails({ ...letter, companyName: company.name, alsoTo: renter.username, endsAt });
  });
  return { endsAt, repeated: false };
}

/** The renter says the trailer is back. Recorded, and the yard is told. Nothing else changes. Safe to repeat. */
export async function reportReturn(rental: Rental, actor: Actor & { userId: string }): Promise<Date> {
  if (rental.returnReportedAt) return rental.returnReportedAt;
  const now = new Date();
  const [row] = await db.update(rentals).set({ returnReportedAt: now, returnReportedBy: actor.userId })
    .where(and(eq(rentals.id, rental.id), eq(rentals.status, rental.status), isNull(rentals.returnReportedAt), isNull(rentals.returnConfirmedAt))).returning();
  if (!row) {
    const again = await storage.getRental(rental.id);
    if (again?.returnReportedAt) return again.returnReportedAt;
    throw new RefusedError(409, "This rental was just changed. Reload the page and try again.");
  }
  await log(rental, actor, "return_reported_by_renter", "Renter says the trailer is back at the yard; waiting for an admin to confirm. The rental and its billing go on until then");
  await emailed(async () => {
    const { company, letter } = await recipientOf(rental);
    await sendReturnReportedEmails({ ...letter, companyName: company.name, reportedAt: now, wasCancelled: rental.status === "cancelled" });
  });
  return now;
}

/** The trailer is not at the yard after all. The renter can report it again. */
export async function clearReturnReport(id: string, actor: Actor): Promise<Rental> {
  const rental = await requireRental(id);
  if (!rental.returnReportedAt || rental.returnConfirmedAt) throw new RefusedError(409, "There is no return report waiting on this rental.");
  const updated = await storage.updateRentalIfCurrent(rental, { returnReportedAt: null, returnReportedBy: null });
  if (!updated) throw new RefusedError(409, CHANGED_MEANWHILE);
  await log(rental, actor, "return_report_cleared", "Admin checked the renter's return report: the trailer is not back. The rental goes on",
    { returnReportedAt: rental.returnReportedAt, returnReportedBy: rental.returnReportedBy });
  return updated;
}

/**
 * An admin has the trailer back at the yard. This is what ends a rental: it
 * closes it, stops the billing and starts the deposit settlement. A cancelled
 * rental whose trailer was still out stays cancelled.
 */
export async function confirmReturn(rental: Rental, actor: Actor & { userId: string }): Promise<Rental> {
  // The routes let only admins in; this is the rule itself.
  if (!actor.isAdminEntry) throw new RefusedError(403, "Only the yard can confirm a return.");
  const scan = returnScan(true, rental);
  if (scan === "already_confirmed") return rental;
  if (scan === "refused") {
    throw new RefusedError(400, isLive(rental)
      ? "No pickup is recorded for this rental. If the renter had the trailer, set the status to In Use first. If not, cancel the rental: everything paid is refunded."
      : `Cannot confirm the return of a rental that is ${rental.status.replace(/_/g, " ")}.`);
  }

  const wasCancelled = rental.status === "cancelled";
  const now = new Date();
  const returned = await db.transaction(async (tx) => {
    const [row] = await tx.update(rentals).set({
      returnConfirmedAt: now,
      // An older rental set to "in use" by hand has no pickup time, and the refund depends on it.
      ...(rental.pickupConfirmedAt ? {} : { pickupConfirmedAt: rental.startDate ?? rental.returnReportedAt ?? now }),
      ...(rental.pickedUpAt ? {} : { pickedUpAt: rental.pickupConfirmedAt ?? rental.startDate ?? rental.returnReportedAt ?? now }),
      ...(wasCancelled ? {} : { status: "completed", agreementResignRequestedAt: null, cancelWhenBillingEnds: false, ...NO_PENDING_PRICE }),
    }).where(and(eq(rentals.id, rental.id), eq(rentals.status, rental.status), eq(rentals.trailerId, rental.trailerId), isNull(rentals.returnConfirmedAt))).returning();
    // To the shop first; an admin publishes it again. Not if it is retired, or was put to another use after a cancellation.
    if (row) {
      await tx.update(trailers).set({ status: "maintenance" })
        .where(and(eq(trailers.id, rental.trailerId), inArray(trailers.status, wasCancelled ? ["rented"] : ["rented", "available"])));
    }
    return row;
  });
  if (!returned) throw new RefusedError(409, CHANGED_MEANWHILE);

  if (!returned.depositPaid && (returned.stripeCustomerId || returned.stripeDepositIntentId)) await closeLatePayments(returned, "the trailer was returned");
  const hadBilling = !!returned.stripeSubscriptionId;
  const billingStopped = await stopBillingOnClose(returned, "trailer returned", actor);
  await log(rental, actor, "return_confirmed",
    `Admin confirmed the trailer is back at the yard. ${wasCancelled ? "The rental was already cancelled." : `Rental completed (it was ${rental.status.replace(/_/g, " ")}).`} Trailer set to maintenance.`
      + (!billingStopped ? " Monthly billing could NOT be stopped." : hadBilling ? " Monthly billing stopped." : "")
      + (rental.depositPaid ? " The security deposit is waiting to be settled." : ""),
    { before: { status: rental.status }, after: { status: returned.status }, returnReportedAt: rental.returnReportedAt, returnConfirmedAt: now });
  await flagDepositRefund(returned, actor);
  await emailed(async () => {
    const { company, letter } = await recipientOf(rental);
    await sendReturnConfirmedEmails({ ...letter, companyName: company.name, confirmedAt: now, wasCancelled });
  });
  return (await storage.getRental(rental.id)) ?? returned;
}

/** A status an admin sets by hand, with the trailer moving in the same step. Returns undefined when the rental changed meanwhile. */
export async function moveStatus(rental: Rental, change: UpdateRental, trailer?: { from: string; to: string }): Promise<Rental | undefined> {
  return db.transaction(async (tx) => {
    const [row] = await tx.update(rentals).set(change).where(and(eq(rentals.id, rental.id), eq(rentals.status, rental.status), eq(rentals.trailerId, rental.trailerId))).returning();
    if (row && trailer) await tx.update(trailers).set({ status: trailer.to }).where(and(eq(trailers.id, rental.trailerId), eq(trailers.status, trailer.from)));
    return row;
  });
}

// ── Delete ──────────────────────────────────────────────────────────────────

/** What the database says; deleteRental also asks Stripe. A rental that was ever signed keeps its records. */
export async function isDeletable(rental: Rental): Promise<boolean> {
  return ["pending_agreement", "cancelled"].includes(rental.status)
    && !rental.agreementSignedAt
    && !rental.depositPaid
    && !rental.reservePaidAt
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

  // Nothing to free: the open rental was what held the trailer. Setting it to
  // available here could publish a unit in the shop.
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
