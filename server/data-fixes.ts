// One-time production data fixes that ship with a deploy.
//
// Each fix is keyed in site_content so it runs exactly once per database,
// and every change is logged with the unit numbers it touched so it can be
// reversed by hand from the admin inventory page if needed.

import { and, desc, eq, inArray, isNotNull, isNull, like, lt, ne, or, sql } from "drizzle-orm";
import { db } from "./db";
import { adminNotes, auditLogs, companies, documents, rentalApplications, rentals, trailers, trailerPhotos, users } from "@shared/schema";
import { raiseActionRequired } from "./action-required";
import { storage } from "./storage";
import { migratePrivateFiles } from "./private-files-migration";
import { REPRESENTATIVE_PHOTO_PATH } from "@shared/trailer-format";
import { YARD } from "@shared/constants";
import { LIST_PRICE_CENTS, REEFER_UNIT } from "@shared/pricing";
import { ADMIN_DOMAINS_TEXT, isAllowedAdminEmail } from "@shared/admin-email";
import { neverRegistered } from "@shared/account-rules";

interface DataFix {
  key: string;
  run: () => Promise<Record<string, unknown>>;
}

// ── 2026-11-04: reprice to $1,699, hide units that need service ───────────

const NEW_PRICE_CENTS = 169900; // $1,699/month, the list price from Nov 2026
const OLD_DEFAULT_CENTS = 150000; // the seed default every unit still carried
const RENTABLE_TYPES = ["reefer", "dry_van"];

// Units that need service before they can be rented. They stay in the admin
// inventory and come back with one click ("Publish to site") once repaired.
//   5074: 2010 Utility reefer, unit not cooling, does not start
//   5201: 2014 Utility reefer, needs reefer unit replacement
//   3772: 2022 Kenworth tractor, needs $10-15K repair
const NEEDS_SERVICE_UNITS = ["5074", "5201", "3772"];

const DEFAULT_LOCATION = "Martinsburg, WV";

async function repriceAndUnlist() {
  const repriced = await db
    .update(trailers)
    .set({ priceMonthly: NEW_PRICE_CENTS })
    .where(and(inArray(trailers.type, RENTABLE_TYPES), eq(trailers.priceMonthly, OLD_DEFAULT_CENTS)))
    .returning({ unitNumber: trailers.unitNumber });

  const hidden = await db
    .update(trailers)
    .set({ status: "maintenance" })
    .where(and(inArray(trailers.unitNumber, NEEDS_SERVICE_UNITS), eq(trailers.status, "available")))
    .returning({ unitNumber: trailers.unitNumber });

  const located = await db
    .update(trailers)
    .set({ location: DEFAULT_LOCATION })
    .where(isNull(trailers.location))
    .returning({ unitNumber: trailers.unitNumber });

  return {
    repricedTo: NEW_PRICE_CENTS,
    repriced: repriced.map((r) => r.unitNumber),
    hidden: hidden.map((r) => r.unitNumber),
    located: located.map((r) => r.unitNumber),
  };
}

// ── 2026-11-04: listing copy ──────────────────────────────────────────────
//
// Descriptions and features become short, factual spec lines. Condition
// adjectives ("clean interior", "good condition"), branding notes, plate
// numbers, stale inspection dates and anything the headline or status
// already says are dropped. Model and make are filled in where the old text
// named them, so the headline reads "2020 Utility 3000R Reefer".

interface ListingCopy {
  make?: string;
  model?: string;
  description: string | null;
  features: string[];
}

const LISTING_COPY: Record<string, ListingCopy> = {
  "5216": { model: "3000R", description: "Refrigerated trailer with a Thermo King reefer unit. Built 06/2019.", features: ["Thermo King reefer unit"] },
  "5213": { model: "3000R", description: "53-foot refrigerated trailer with a Carrier Precedent reefer unit. Built 06/2017.", features: ["53 ft", "Carrier Precedent reefer unit"] },
  "5121": { model: "3000R", description: null, features: [] },
  "11": { description: "Refrigerated trailer with a roll-up rear door.", features: ["Roll-up rear door"] },
  "5708": { description: "White dry van with minor cosmetic wear on the exterior.", features: [] },
  "5225": { make: "Wabash", description: null, features: [] }, // VIN prefix 1JJ is Wabash National; "WANC" was shorthand
  "5061": { description: null, features: [] },
  "5221": { model: "3000R", description: "Refrigerated trailer with a Carrier Precedent reefer unit.", features: ["Carrier Precedent reefer unit"] },
  "5686": { model: "DuraPlate", description: "Dry van with DuraPlate composite sidewalls.", features: ["DuraPlate composite sidewalls"] },
  "5821": { description: "53-foot dry van.", features: ["53 ft"] },
  "5202": { model: "3000R", description: "Refrigerated trailer with a Thermo King reefer unit and aluminum T-floor.", features: ["Thermo King reefer unit", "Aluminum T-floor"] },
  "5062": { model: "3000R", description: "Refrigerated trailer with a Carrier Precedent S-700 reefer unit. CARB 2026 compliant. Built 08/2006.", features: ["Carrier Precedent S-700 reefer unit", "CARB 2026 compliant"] },
  "5074": { description: "Reefer unit not cooling; does not start. Needs service before rental.", features: [] },
  "5201": { description: "Needs reefer unit replacement before rental.", features: [] },
  "3772": { description: "Needs major repair (estimated $10-15K) before use.", features: [] },
  "4659": { model: "T680", description: null, features: [] },
  "9004": { model: "T680", description: null, features: [] },
};

async function listingCopy() {
  const updated: string[] = [];
  for (const [unitNumber, copy] of Object.entries(LISTING_COPY)) {
    const rows = await db
      .update(trailers)
      .set({
        description: copy.description,
        features: JSON.stringify(copy.features),
        ...(copy.model !== undefined ? { model: copy.model } : {}),
        ...(copy.make !== undefined ? { make: copy.make } : {}),
      })
      .where(eq(trailers.unitNumber, unitNumber))
      .returning({ unitNumber: trailers.unitNumber });
    if (rows.length) updated.push(unitNumber);
  }
  return { updated };
}

// ── 2026-11-04: representative photos ─────────────────────────────────────
//
// Five Utility-line reefers had no photos of their own and were showing unit
// 5213's picture. Each now gets a labeled collage composed from the fleet's
// own photos of the same model line (attached_assets/representative/), and
// the borrowed 5213 photo row is removed. An admin can delete the collage
// from the unit the moment real photos are uploaded.

const REPRESENTATIVE_COLLAGES: Record<string, string> = {
  "5061": `${REPRESENTATIVE_PHOTO_PATH}5061-fleet.jpg`, // composed from sister 2007 Utility 3000R (unit 5062)
  "5225": `${REPRESENTATIVE_PHOTO_PATH}5225-fleet.jpg`,
  "11": `${REPRESENTATIVE_PHOTO_PATH}11-fleet.jpg`,
  "5074": `${REPRESENTATIVE_PHOTO_PATH}5074-fleet.jpg`,
  "5201": `${REPRESENTATIVE_PHOTO_PATH}5201-fleet.jpg`,
};

async function representativePhotos() {
  const updated: string[] = [];
  for (const [unitNumber, url] of Object.entries(REPRESENTATIVE_COLLAGES)) {
    const [t] = await db.select({ id: trailers.id }).from(trailers).where(eq(trailers.unitNumber, unitNumber));
    if (!t) continue;
    await db
      .delete(trailerPhotos)
      .where(and(eq(trailerPhotos.trailerId, t.id), like(trailerPhotos.url, "%/attached_assets/5213/%")));
    await db.insert(trailerPhotos).values({ trailerId: t.id, url, isPrimary: true, displayOrder: 0 });
    updated.push(unitNumber);
  }
  return { updated };
}

// ── 2026-11-04: the yard is in Inwood, WV (I-81 exit 5) ────────────────────
//
// Every unit carried the Martinsburg default. The listing location follows
// YARD.listingLocation so cards, filters and structured data all say Inwood.

async function yardInwood() {
  const moved = await db
    .update(trailers)
    .set({ location: YARD.listingLocation })
    .where(or(isNull(trailers.location), eq(trailers.location, DEFAULT_LOCATION)))
    .returning({ unitNumber: trailers.unitNumber });
  return { location: YARD.listingLocation, moved: moved.map((r) => r.unitNumber) };
}

// ── 2026-11-05: $1,790 with reefer hours included; Thermo King Precedent ──
//
// Sam's pricing from 2026-11-05: every rentable trailer lists at $1,790/month
// with reefer engine hours included (no rate is set on any unit, so nothing
// bills hours). Every reefer in the fleet runs a Thermo King Precedent unit;
// two listings had the unit filed as "Carrier Precedent" (Precedent is a
// Thermo King line) and several did not name it at all.

const PREVIOUS_PRICE_CENTS = 169900;
const PRECEDENT = `${REEFER_UNIT} reefer unit`;

const REEFER_COPY: Record<string, { description: string; features: string[] }> = {
  "5216": { description: `Refrigerated trailer with a ${PRECEDENT}. Built 06/2019.`, features: [PRECEDENT] },
  "5213": { description: `53-foot refrigerated trailer with a ${PRECEDENT}. Built 06/2017.`, features: ["53 ft", PRECEDENT] },
  "5121": { description: `Refrigerated trailer with a ${PRECEDENT}.`, features: [PRECEDENT] },
  "11": { description: `Refrigerated trailer with a ${PRECEDENT} and a roll-up rear door.`, features: [PRECEDENT, "Roll-up rear door"] },
  "5225": { description: `Refrigerated trailer with a ${PRECEDENT}.`, features: [PRECEDENT] },
  "5061": { description: `Refrigerated trailer with a ${PRECEDENT}.`, features: [PRECEDENT] },
  "5221": { description: `Refrigerated trailer with a ${PRECEDENT}.`, features: [PRECEDENT] },
  "5202": { description: `Refrigerated trailer with a ${PRECEDENT} and aluminum T-floor.`, features: [PRECEDENT, "Aluminum T-floor"] },
  "5062": { description: `Refrigerated trailer with a ${REEFER_UNIT} S-700 reefer unit. CARB 2026 compliant. Built 08/2006.`, features: [`${REEFER_UNIT} S-700 reefer unit`, "CARB 2026 compliant"] },
};

async function repriceAndPrecedent() {
  const repriced = await db
    .update(trailers)
    .set({ priceMonthly: LIST_PRICE_CENTS.reefer })
    .where(and(inArray(trailers.type, RENTABLE_TYPES), eq(trailers.priceMonthly, PREVIOUS_PRICE_CENTS)))
    .returning({ unitNumber: trailers.unitNumber });

  const relabeled: string[] = [];
  for (const [unitNumber, copy] of Object.entries(REEFER_COPY)) {
    const rows = await db
      .update(trailers)
      .set({ description: copy.description, features: JSON.stringify(copy.features) })
      .where(and(eq(trailers.unitNumber, unitNumber), eq(trailers.type, "reefer")))
      .returning({ unitNumber: trailers.unitNumber });
    if (rows.length) relabeled.push(unitNumber);
  }

  return { repricedTo: LIST_PRICE_CENTS.reefer, repriced: repriced.map((r) => r.unitNumber), relabeled };
}

// ── 2026-11-05 (later): dry vans at $1,390 ────────────────────────────────
//
// Sam's second pricing note of the day: reefers stay at $1,790, dry vans list
// at $1,390. Every dry van is repriced, listed or not, so a hidden unit comes
// back at the right number when it is published again. Existing rentals keep
// their own monthly_rate; only the list price on the trailer changes.

async function dryVanPrice() {
  const repriced = await db
    .update(trailers)
    .set({ priceMonthly: LIST_PRICE_CENTS.dry_van })
    .where(and(eq(trailers.type, "dry_van"), ne(trailers.priceMonthly, LIST_PRICE_CENTS.dry_van)))
    .returning({ unitNumber: trailers.unitNumber });
  return { repricedTo: LIST_PRICE_CENTS.dry_van, repriced: repriced.map((r) => r.unitNumber) };
}

// ── 2026-12-22: who has already proved their email address ─────────────────
//
// Admins, and everyone who opened the invite link sent to their mailbox.
// Accounts made on the public sign-up page have proved nothing and are asked
// to confirm their email once.

// The summary lists the renters who already have a company and must confirm: a
// company was linked to their sign-up without an invite. The dashboard asks them
// to confirm and shows nothing else until they do.

async function verifiedEmails() {
  const invited = db
    .select({ id: auditLogs.entityId })
    .from(auditLogs)
    .where(inArray(auditLogs.actionType, ["account_registered", "admin_account_activated"]));
  const verified = await db
    .update(users)
    .set({ emailVerifiedAt: new Date() })
    .where(and(isNull(users.emailVerifiedAt), eq(users.isActive, true), or(eq(users.role, "admin"), inArray(users.id, invited))))
    .returning({ id: users.id });
  const mustConfirm = await db
    .select({ id: users.id })
    .from(users)
    .where(and(isNull(users.emailVerifiedAt), eq(users.isActive, true), isNotNull(users.companyId)));
  return { verified: verified.length, rentersWhoMustConfirm: mustConfirm.map((u) => u.id) };
}

// ── 2026-12-22: review links that worked without signing in ───────────────
//
// Nothing reads these tokens any more. They are erased so that no old email
// holds a value that means anything.

async function eraseAdminTokens() {
  const erased = await db
    .update(rentalApplications)
    .set({ adminToken: null })
    .where(isNotNull(rentalApplications.adminToken))
    .returning({ id: rentalApplications.id });
  return { erased: erased.length };
}

// ── 2026-12-22: which existing notes were meant for the renter ─────────────
//
// Rental messages, and the questions, replies and insurance requests the site
// itself records on an application. Every other note was written under the
// label "internal note (not sent to renter)" and stays internal.
//
// Only notes from before this release first started. Since then the site writes
// internal notes on rentals too, and if this runs late it must not share those.

const FIRST_START_KEY = "datafix:2026-12-22-first-start";

async function firstStart(): Promise<Date> {
  const known = await storage.getSiteContent(FIRST_START_KEY);
  if (known) return new Date(known);
  const now = new Date();
  await storage.setSiteContent(FIRST_START_KEY, now.toISOString());
  return now;
}

async function sharedNotes() {
  const shared = await db
    .update(adminNotes)
    .set({ isShared: true })
    .where(and(lt(adminNotes.createdAt, await firstStart()), or(
      eq(adminNotes.entityType, "rental"),
      like(adminNotes.body, "[More Info Request]%"),
      like(adminNotes.body, "[Renter Reply]%"),
      like(adminNotes.body, "[COI Request]%"),
    )))
    .returning({ id: adminNotes.id });
  return { shared: shared.length };
}

// ── 2026-12-22: which unsigned agreements were already emailed ─────────────
//
// Until now only the audit log knew. Editing a rental re-sends an agreement the
// renter already has, so the rentals still waiting for a signature need it too.

async function agreementsSent() {
  const waiting = await db.select({ id: rentals.id }).from(rentals)
    .where(and(eq(rentals.status, "pending_agreement"), isNull(rentals.agreementSentAt)));
  const marked: string[] = [];
  for (const { id } of waiting) {
    const [sent] = await db.select({ at: auditLogs.createdAt }).from(auditLogs)
      .where(and(eq(auditLogs.entityType, "rental"), eq(auditLogs.entityId, id), eq(auditLogs.actionType, "agreement_email_sent")))
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    if (!sent) continue;
    await db.update(rentals).set({ agreementSentAt: sent.at }).where(eq(rentals.id, id));
    marked.push(id);
  }
  return { marked };
}

// ── 2026-12-23: the paid 30 days start at the pickup ───────────────────────
//
// Rentals from before keep their dates: start_date, the day they paid, is not
// touched, and neither is their billing. This only writes down when they paid
// and that the trailer has been picked up, which the refund rule asks. A rental
// whose trailer was swapped lost its pickup time; it counts as picked up.
//
// A paid rental without any trace of a pickup is asked about, one by one: the
// yard often did not record it, and whether it left decides what a cancellation
// refunds. Until somebody says so it counts as started (pickupUnrecorded).
//
// One an admin activated unpaid got that day as its start date. Nothing was paid
// or billed from it, so its 30 days start at the pickup like any other's.

async function periodStartsAtPickup() {
  const paid = await db.update(rentals).set({ firstPaymentAt: rentals.startDate })
    .where(and(eq(rentals.depositPaid, true), isNull(rentals.firstPaymentAt), isNotNull(rentals.startDate))).returning({ id: rentals.id });
  const scanned = db.select({ id: auditLogs.entityId }).from(auditLogs).where(and(eq(auditLogs.entityType, "rental"), eq(auditLogs.actionType, "pickup_confirmed")));
  const pickedUp = await db.update(rentals)
    .set({ pickedUpAt: sql`coalesce(${rentals.pickupConfirmedAt}, ${rentals.startDate}, ${rentals.pickupDate}, ${rentals.createdAt})` })
    .where(and(isNull(rentals.pickedUpAt), or(
      isNotNull(rentals.pickupConfirmedAt),
      isNotNull(rentals.returnConfirmedAt),
      inArray(rentals.status, ["active_in_use", "completed"]),
      and(isNotNull(rentals.trailerSwappedAt), isNotNull(rentals.startDate)),
      inArray(rentals.id, scanned),
    ))).returning({ id: rentals.id });
  const dateCleared = await db.update(rentals).set({ startDate: null })
    .where(and(eq(rentals.status, "active"), eq(rentals.depositPaid, false), isNull(rentals.pickedUpAt), isNull(rentals.stripeSubscriptionId), isNotNull(rentals.startDate))).returning({ id: rentals.id });
  // These keep counting from the payment.
  const waiting = await db.select({ id: rentals.id }).from(rentals)
    .where(and(eq(rentals.status, "active"), eq(rentals.depositPaid, true), isNull(rentals.pickedUpAt), isNotNull(rentals.startDate)));
  for (const { id } of waiting) {
    await raiseActionRequired({
      rentalId: id,
      actionType: "pickup_unrecorded",
      title: "is this trailer out?",
      message: "This rental is paid and active, but no pickup was recorded. If the renter has the trailer, set the status to In Use. If it is still at the yard, stop the monthly billing if there is any and clear the start date under Edit: the 30 days then start at the pickup, and cancelling refunds everything.",
      dedupeKey: "pickup_unrecorded",
    });
  }
  return { paid: paid.length, pickedUp: pickedUp.length, dateCleared: dateCleared.map((r) => r.id), pickupUnrecorded: waiting.map((r) => r.id) };
}

// ── 2026-12-23: which files staff have already reviewed ────────────────────
//
// Until now only the company said "reviewed". A file counts when an admin
// uploaded it, when it was there at the company's last review, or when the
// company counts as reviewed now.

async function reviewedDocuments() {
  const open = and(isNull(documents.reviewedAt), isNotNull(documents.companyId), isNull(documents.rentalId), eq(documents.isAdminOnly, false));
  const lastReview = sql`(select max(${auditLogs.createdAt}) from ${auditLogs} where ${auditLogs.entityType} = 'company' and ${auditLogs.actionType} = 'documents_reviewed_by_admin' and ${auditLogs.entityId} = ${documents.companyId})`;
  const byLog = await db.update(documents).set({ reviewedAt: lastReview })
    .where(and(open, sql`${documents.createdAt} <= ${lastReview}`)).returning({ id: documents.id });
  const byAdmin = await db.update(documents).set({ reviewedAt: documents.createdAt })
    .where(and(open, inArray(documents.uploadedBy, db.select({ id: users.id }).from(users).where(eq(users.role, "admin"))))).returning({ id: documents.id });
  const byStatus = await db.update(documents).set({ reviewedAt: new Date() })
    .where(and(open, inArray(documents.companyId, db.select({ id: companies.id }).from(companies).where(eq(companies.docsStatus, "reviewed"))))).returning({ id: documents.id });
  return { byLog: byLog.length, byAdmin: byAdmin.length, byStatus: byStatus.length };
}

// ── 2026-12-23: admin invites to addresses the business does not control ─────
//
// Such an invite can no longer be made, resent or used. Cancelled here so the
// Users page says so as well.

async function outsideAdminInvites() {
  const cancelled: string[] = [];
  for (const u of await storage.listUsers("admin")) {
    if (!u.inviteToken || !neverRegistered(u) || isAllowedAdminEmail(u.username)) continue;
    await storage.updateUser(u.id, { inviteToken: null, inviteExpiry: null });
    await storage.createAuditLog({
      userId: null, actionType: "admin_invite_cancelled", entityType: "user", entityId: u.id,
      description: `Admin invite of ${u.username} cancelled: its address is not at ${ADMIN_DOMAINS_TEXT}. The link no longer works`,
      metadata: JSON.stringify({ targetEmail: u.username, inviteExpiry: u.inviteExpiry }), isAdminEntry: true, ipAddress: null,
    });
    cancelled.push(u.id);
  }
  return { cancelled };
}

const FIXES: DataFix[] = [
  { key: "datafix:2026-11-04-reprice-and-unlist", run: repriceAndUnlist },
  { key: "datafix:2026-11-04-listing-copy", run: listingCopy },
  { key: "datafix:2026-11-04-representative-photos", run: representativePhotos },
  { key: "datafix:2026-11-04-yard-inwood", run: yardInwood },
  { key: "datafix:2026-11-05-reprice-1790-precedent", run: repriceAndPrecedent },
  { key: "datafix:2026-11-05-dry-van-1390", run: dryVanPrice },
  { key: "datafix:2026-12-22-verified-emails", run: verifiedEmails },
  { key: "datafix:2026-12-22-erase-admin-tokens", run: eraseAdminTokens },
  { key: "datafix:2026-12-22-shared-notes", run: sharedNotes },
  { key: "datafix:2026-12-22-agreements-sent", run: agreementsSent },
  { key: "datafix:2026-12-23-period-starts-at-pickup", run: periodStartsAtPickup },
  { key: "datafix:2026-12-23-reviewed-documents", run: reviewedDocuments },
  { key: "datafix:2026-12-23-outside-admin-invites", run: outsideAdminInvites },
];

async function applyOnce(fix: DataFix): Promise<void> {
  try {
    // An empty value is still a record that it ran.
    if ((await storage.getSiteContent(fix.key)) !== undefined) return;
    const summary = { ranAt: new Date().toISOString(), ...(await fix.run()) };
    await storage.setSiteContent(fix.key, JSON.stringify(summary));
    console.log(`[datafix] applied ${fix.key}: ${JSON.stringify(summary)}`);
  } catch (err) {
    console.error(`[datafix] ${fix.key} failed; it will run again on the next start:`, err);
  }
}

export async function runDataFixes(): Promise<void> {
  // Set on the very first start, even when a fix that needs it fails then.
  await firstStart().catch((err) => console.error("[datafix] could not record the first start:", err));
  for (const fix of FIXES) await applyOnce(fix);
}

/**
 * Not one of FIXES: it calls Cloudinary for every file, so it runs once the site
 * is already answering, and earlier releases cannot open a file it has moved, so
 * it waits until MIGRATE_PRIVATE_FILES=true says there is no going back to one.
 */
export async function runPrivateFilesMigration(): Promise<void> {
  if (process.env.MIGRATE_PRIVATE_FILES !== "true") return;
  await applyOnce({ key: "datafix:2026-12-22-private-files", run: migratePrivateFiles });
}
