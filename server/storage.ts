import {
  type User,
  type InsertUser,
  type Trailer,
  type InsertTrailer,
  type TrailerPhoto,
  type InsertTrailerPhoto,
  type TrailerWithPhotos,
  type Company,
  type InsertCompany,
  type RentalApplication,
  type Rental,
  type Document,
  type InsertDocument,
  type AuditLog,
  type InsertAuditLog,
  type AdminNote,
  type InsertAdminNote,
  type EngineHourEntry,
  type DriverApplication,
  type CheckinPhoto,
  type Contact,
  type InsertContact,
  type Testimonial,
  type InsertTestimonial,
  type SiteContent,
  type EmailLog,
  type JobListing,
  type RentalAdjustment,
  type InsertJobListing,
  users,
  trailers,
  trailerPhotos,
  companies,
  contacts,
  testimonials,
  siteContent,
  emailLogs,
  rentalApplications,
  rentals,
  documents,
  auditLogs,
  adminNotes,
  engineHourEntries,
  driverApplications,
  checkinPhotos,
  jobListings,
  marketingSuppressions,
  rentalAdjustments,
  processedEvents,
} from "@shared/schema";
import { db } from "./db";
import { eq, desc, and, or, ne, gt, gte, lt, lte, notInArray, sql, isNull } from "drizzle-orm";
import type { AccountActivity } from "@shared/account-rules";

import { CLOSED_STATUSES } from "@shared/rental-rules";

// Inferred insert types from Drizzle (include all columns, auto-gen fields are optional)
type InsertRentalApplication = typeof rentalApplications.$inferInsert;
type UpdateRentalApplication = Partial<Omit<InsertRentalApplication, "id" | "createdAt">>;
type InsertRental = Omit<typeof rentals.$inferInsert, "id" | "createdAt">;
export type UpdateRental = Partial<Omit<typeof rentals.$inferInsert, "id" | "createdAt">>;
// Full Drizzle insert type for users (includes inviteToken / inviteExpiry)
type InsertUserFull = typeof users.$inferInsert;

export interface IStorage {
  // Users
  getUser(id: string): Promise<User | undefined>;
  /** Ignores case. An exact match wins, for accounts made before emails were stored in lower case. */
  getUserByEmail(email: string): Promise<User | undefined>;
  getUserByInviteToken(token: string): Promise<User | undefined>;
  listUsers(role?: string): Promise<User[]>;
  /** The company's renter account; an active one before an invited one. */
  getRenterOfCompany(companyId: string): Promise<User | undefined>;
  createUser(user: typeof users.$inferInsert): Promise<User>;
  updateUser(id: string, data: Partial<typeof users.$inferInsert>): Promise<User | undefined>;
  getAccountActivity(user: Pick<User, "id" | "username">): Promise<AccountActivity>;
  replaceUnconfirmedSignUp(id: string, data: Partial<typeof users.$inferInsert>): Promise<User | undefined>;
  listUnconfirmedSignUps(linkExpiredBefore: Date): Promise<User[]>;
  deleteUnconfirmedSignUp(id: string, linkExpiredBefore: Date): Promise<boolean>;

  // Trailers
  getTrailers(status?: string, excludeInactive?: boolean): Promise<TrailerWithPhotos[]>;
  getTrailer(id: string): Promise<TrailerWithPhotos | undefined>;
  createTrailer(trailer: InsertTrailer): Promise<Trailer>;
  updateTrailer(id: string, data: Partial<InsertTrailer>): Promise<Trailer | undefined>;

  // Trailer Photos
  addTrailerPhoto(photo: InsertTrailerPhoto): Promise<TrailerPhoto>;
  updateTrailerPhoto(id: string, data: Partial<Pick<TrailerPhoto, "isPrimary" | "displayOrder">>): Promise<TrailerPhoto | undefined>;
  getTrailerPhoto(id: string): Promise<TrailerPhoto | undefined>;
  deleteTrailerPhoto(id: string): Promise<void>;

  // Companies
  getCompany(id: string): Promise<Company | undefined>;
  createCompany(company: InsertCompany): Promise<Company>;
  updateCompany(id: string, data: Partial<InsertCompany>): Promise<Company | undefined>;
  listCompaniesAwaitingReview(): Promise<Company[]>;
  /** Mark documents reviewed only if they are still the set submitted at this moment. */
  markDocsReviewedIf(id: string, submittedAt: Date): Promise<Company | undefined>;

  // Rental Applications
  createRentalApplication(app: InsertRentalApplication): Promise<RentalApplication>;
  getRentalApplication(id: string): Promise<RentalApplication | undefined>;
  getRentalApplicationByRenterToken(renterToken: string): Promise<RentalApplication | undefined>;
  listRentalApplications(status?: string): Promise<RentalApplication[]>;
  listRentalApplicationsByEmail(email: string): Promise<RentalApplication[]>;
  updateRentalApplication(id: string, data: UpdateRentalApplication): Promise<RentalApplication | undefined>;

  // Rentals
  getRental(id: string): Promise<Rental | undefined>;
  getRentalBySubscriptionId(subscriptionId: string): Promise<Rental | undefined>;
  getRentalByPickupToken(token: string): Promise<Rental | undefined>;
  getRentalByReturnToken(token: string): Promise<Rental | undefined>;
  listRentals(companyId?: string): Promise<Rental[]>;
  createRental(rental: InsertRental): Promise<Rental>;
  updateRental(id: string, data: UpdateRental): Promise<Rental | undefined>;
  /**
   * Attach a subscription only if the rental has none (or already this one):
   * a compare-and-set so the webhook and the dashboard's return call cannot
   * both "win". Returns the row when this call attached it, else undefined.
   */
  attachSubscriptionIfUnset(id: string, subscriptionId: string, data: UpdateRental): Promise<Rental | undefined>;
  /** Update only while the rental is still in this status. Undefined: it had moved on. */
  updateRentalIfStatus(id: string, status: string, data: UpdateRental): Promise<Rental | undefined>;
  /** Update only while the rental is still in the status and on the agreement version the caller read. */
  updateRentalIfCurrent(rental: Pick<Rental, "id" | "status" | "agreementVersion">, data: UpdateRental): Promise<Rental | undefined>;
  listRentalsByApplication(applicationId: string): Promise<Rental[]>;
  /** The rental that has this trailer promised or out, if any. */
  getOpenRentalForTrailer(trailerId: string): Promise<Rental | undefined>;
  /** Every trailer an open rental holds, with that rental. */
  getOpenRentalsByTrailer(): Promise<Map<string, Rental>>;
  /** Update only while the rental still records this subscription id. */
  updateRentalIfSubscription(id: string, subscriptionId: string, data: UpdateRental): Promise<Rental | undefined>;

  /** The rental whose first payment this is. */
  getRentalByFirstPayment(paymentIntentId: string): Promise<Rental | undefined>;
  listRentalsByStripeCustomer(customerId: string): Promise<Rental[]>;
  getRentalByOverdueInvoice(invoiceId: string): Promise<Rental | undefined>;

  // Refunds and disputes
  /** Insert, or bring the stored row to this status and amount. The part is set once. */
  saveRentalAdjustment(data: typeof rentalAdjustments.$inferInsert): Promise<RentalAdjustment>;
  /** Oldest first. Without an id: every rental's. */
  listRentalAdjustments(rentalId?: string): Promise<RentalAdjustment[]>;

  // Things that must happen once
  /** "new": the caller does it, then calls finishOnce or releaseOnce. "done": it was done. "busy": somebody is doing it. */
  claimOnce(id: string, type: string): Promise<"new" | "done" | "busy">;
  finishOnce(id: string): Promise<void>;
  /** It failed; the next try may start at once. */
  releaseOnce(id: string): Promise<void>;

  // Documents
  createDocument(doc: InsertDocument): Promise<Document>;
  getDocument(id: string): Promise<Document | undefined>;
  getDocuments(companyId?: string, rentalId?: string): Promise<Document[]>;
  deleteDocument(id: string): Promise<void>;
  deleteUnreviewedDocument(id: string): Promise<boolean>;
  /** Files attached to an application that has not been approved yet. */
  getApplicationDocuments(applicationId: string): Promise<Document[]>;
  /** On approval: the application's files become the company's. Safe to repeat. */
  moveApplicationDocuments(applicationId: string, companyId: string): Promise<Document[]>;

  // Admin Notes
  createAdminNote(note: InsertAdminNote): Promise<AdminNote>;
  getAdminNotes(entityType: string, entityId: string): Promise<AdminNote[]>;
  deleteAdminNote(id: string): Promise<AdminNote | undefined>;

  // Audit Logs
  createAuditLog(log: InsertAuditLog): Promise<AuditLog>;
  /**
   * Whether an entry already exists for this entity. `metadata` matches one
   * string field of the stored JSON, which is how Stripe events and one-time
   * alerts are recognised when they are delivered again.
   */
  /** `metadata` without a value asks only whether the key is there. */
  hasAuditLog(opts: { entityType: string; entityId: string; actionTypes?: string[]; metadata?: { key: string; value?: string } }): Promise<boolean>;
  getAuditLogs(entityType?: string, entityId?: string): Promise<AuditLog[]>;
  getAuditLogsFiltered(opts: { entityType?: string; entityId?: string; actionType?: string; userId?: string; from?: Date; to?: Date; search?: string; limit?: number; offset?: number }): Promise<{ logs: AuditLog[]; total: number }>;

  // Engine Hour Entries
  createEngineHourEntry(entry: typeof engineHourEntries.$inferInsert): Promise<EngineHourEntry>;
  getEngineHourEntries(rentalId: string): Promise<EngineHourEntry[]>;
  /** `since`: ignore readings from before a trailer swap. */
  getLatestEngineHourEntry(rentalId: string, since?: Date | null): Promise<EngineHourEntry | undefined>;
  updateEngineHourEntry(id: string, data: Partial<typeof engineHourEntries.$inferInsert>): Promise<EngineHourEntry | undefined>;

  // Driver Applications
  createDriverApplication(data: typeof driverApplications.$inferInsert): Promise<DriverApplication>;
  getDriverApplication(id: string): Promise<DriverApplication | undefined>;
  listDriverApplications(status?: string): Promise<DriverApplication[]>;
  updateDriverApplication(id: string, data: Partial<typeof driverApplications.$inferInsert>): Promise<DriverApplication | undefined>;

  // Check-in Photos
  createCheckinPhoto(data: typeof checkinPhotos.$inferInsert): Promise<CheckinPhoto>;
  getCheckinPhoto(id: string): Promise<CheckinPhoto | undefined>;
  getCheckinPhotos(rentalId: string): Promise<CheckinPhoto[]>;

  // Marketing suppressions (unsubscribe list, keyed by lowercased email)
  /** Returns true when the address was not already suppressed. */
  addMarketingSuppression(email: string, source: string): Promise<boolean>;
  isMarketingSuppressed(email: string): Promise<boolean>;

  // Contacts
  createContact(data: InsertContact): Promise<Contact>;
  listContacts(status?: string): Promise<Contact[]>;
  updateContactStatus(id: string, status: string): Promise<Contact | undefined>;

  // Testimonials
  listTestimonials(activeOnly?: boolean): Promise<Testimonial[]>;
  createTestimonial(data: InsertTestimonial): Promise<Testimonial>;
  updateTestimonial(id: string, data: Partial<InsertTestimonial>): Promise<Testimonial | undefined>;
  deleteTestimonial(id: string): Promise<void>;

  // Site Content
  getSiteContent(key: string): Promise<string | undefined>;
  setSiteContent(key: string, value: string): Promise<void>;
  getAllSiteContent(): Promise<SiteContent[]>;

  // Password Reset
  getUserByResetToken(token: string): Promise<User | undefined>;

  // Email Logs
  createEmailLog(data: { recipient: string; sender?: string; subject: string; template: string; entityType?: string; entityId?: string; status: string; error?: string }): Promise<void>;
  emailsSentSince(recipient: string, template: string, since: Date): Promise<Date[]>;
  getEmailLogs(opts?: { entityType?: string; entityId?: string; limit?: number }): Promise<EmailLog[]>;

  // Job Listings
  listJobListings(activeOnly?: boolean): Promise<JobListing[]>;
  getJobListing(id: string): Promise<JobListing | undefined>;
  createJobListing(data: InsertJobListing): Promise<JobListing>;
  updateJobListing(id: string, data: Partial<InsertJobListing>): Promise<JobListing | undefined>;
  deleteJobListing(id: string): Promise<void>;
}

/** The WHERE of a change that must not land on a rental somebody else changed in the meantime. */
export function isCurrent(rental: Pick<Rental, "id" | "status" | "agreementVersion">) {
  return and(eq(rentals.id, rental.id), eq(rentals.status, rental.status), eq(rentals.agreementVersion, rental.agreementVersion));
}

function normalizePhotoUrl(url: string): string {
  if (url && !url.startsWith('/') && !url.startsWith('http')) return '/' + url;
  return url;
}

/** The part of isReplaceableSignUp (shared/account-rules.ts) that is on the account itself. */
const unconfirmedSignUp = and(
  eq(users.role, "renter"), eq(users.isActive, true), isNull(users.emailVerifiedAt), isNull(users.inviteToken), isNull(users.companyId),
);

export class DatabaseStorage implements IStorage {
  // ── Users ──────────────────────────────────────────────────────────
  async getUser(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user ?? undefined;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db
      .select()
      .from(users)
      .where(sql`lower(${users.username}) = lower(${email})`)
      .orderBy(desc(sql`${users.username} = ${email}`))
      .limit(1);
    return user ?? undefined;
  }

  async getUserByInviteToken(token: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.inviteToken, token));
    return user ?? undefined;
  }

  async listUsers(role?: string): Promise<User[]> {
    if (role) {
      return db.select().from(users).where(eq(users.role, role)).orderBy(desc(users.createdAt));
    }
    return db.select().from(users).orderBy(desc(users.createdAt));
  }

  async getRenterOfCompany(companyId: string): Promise<User | undefined> {
    const [user] = await db.select().from(users)
      .where(and(eq(users.companyId, companyId), eq(users.role, "renter")))
      .orderBy(desc(users.isActive), desc(users.createdAt))
      .limit(1);
    return user ?? undefined;
  }

  async createUser(insertUser: InsertUserFull): Promise<User> {
    const [user] = await db.insert(users).values(insertUser).returning();
    return user;
  }

  async updateUser(id: string, data: Partial<InsertUserFull>): Promise<User | undefined> {
    const [user] = await db.update(users).set(data).where(eq(users.id, id)).returning();
    return user ?? undefined;
  }

  async getAccountActivity(user: Pick<User, "id" | "username">): Promise<AccountActivity> {
    const [r, a, d] = await Promise.all([
      db.$count(rentals, eq(rentals.userId, user.id)),
      db.$count(rentalApplications, sql`lower(trim(${rentalApplications.email})) = lower(${user.username})`),
      db.$count(documents, eq(documents.uploadedBy, user.id)),
    ]);
    return { rentals: r, applications: a, documents: d };
  }

  /** Nothing when the account was confirmed, invited or given a company in the meantime. */
  async replaceUnconfirmedSignUp(id: string, data: Partial<InsertUserFull>): Promise<User | undefined> {
    const [user] = await db.update(users).set(data).where(and(eq(users.id, id), unconfirmedSignUp)).returning();
    return user ?? undefined;
  }

  async listUnconfirmedSignUps(linkExpiredBefore: Date): Promise<User[]> {
    return db.select().from(users).where(and(unconfirmedSignUp, lt(users.emailVerificationExpiry, linkExpiredBefore)));
  }

  /** Asked again here, so an account that just got a new link stays. */
  async deleteUnconfirmedSignUp(id: string, linkExpiredBefore: Date): Promise<boolean> {
    const gone = await db.delete(users).where(and(eq(users.id, id), unconfirmedSignUp, lt(users.emailVerificationExpiry, linkExpiredBefore))).returning({ id: users.id });
    return gone.length > 0;
  }

  // ── Trailers ───────────────────────────────────────────────────────
  async getTrailers(status?: string, excludeInactive = false): Promise<TrailerWithPhotos[]> {
    let rows: Trailer[];
    if (status) {
      rows = await db.select().from(trailers).where(eq(trailers.status, status)).orderBy(desc(trailers.createdAt));
    } else if (excludeInactive) {
      rows = await db.select().from(trailers).where(ne(trailers.status, "inactive")).orderBy(desc(trailers.createdAt));
    } else {
      rows = await db.select().from(trailers).orderBy(desc(trailers.createdAt));
    }

    const photos = await db.select().from(trailerPhotos);
    return rows.map((t) => ({
      ...t,
      photos: photos
        .filter((p) => p.trailerId === t.id)
        .sort((a, b) => a.displayOrder - b.displayOrder)
        .map((p) => ({ ...p, url: normalizePhotoUrl(p.url) })),
    }));
  }

  async getTrailer(id: string): Promise<TrailerWithPhotos | undefined> {
    const [trailer] = await db.select().from(trailers).where(eq(trailers.id, id));
    if (!trailer) return undefined;
    const photos = await db
      .select()
      .from(trailerPhotos)
      .where(eq(trailerPhotos.trailerId, id))
      .orderBy(trailerPhotos.displayOrder);
    return { ...trailer, photos: photos.map((p) => ({ ...p, url: normalizePhotoUrl(p.url) })) };
  }

  async createTrailer(insertTrailer: InsertTrailer): Promise<Trailer> {
    const [trailer] = await db.insert(trailers).values(insertTrailer).returning();
    return trailer;
  }

  async updateTrailer(id: string, data: Partial<InsertTrailer>): Promise<Trailer | undefined> {
    const [trailer] = await db.update(trailers).set(data).where(eq(trailers.id, id)).returning();
    return trailer ?? undefined;
  }

  // ── Trailer Photos ─────────────────────────────────────────────────
  async addTrailerPhoto(photo: InsertTrailerPhoto): Promise<TrailerPhoto> {
    const [row] = await db.insert(trailerPhotos).values(photo).returning();
    return row;
  }

  async updateTrailerPhoto(
    id: string,
    data: Partial<Pick<TrailerPhoto, "isPrimary" | "displayOrder">>
  ): Promise<TrailerPhoto | undefined> {
    const [row] = await db.update(trailerPhotos).set(data).where(eq(trailerPhotos.id, id)).returning();
    return row ?? undefined;
  }

  async getTrailerPhoto(id: string): Promise<TrailerPhoto | undefined> {
    const [row] = await db.select().from(trailerPhotos).where(eq(trailerPhotos.id, id));
    return row ?? undefined;
  }

  async deleteTrailerPhoto(id: string): Promise<void> {
    await db.delete(trailerPhotos).where(eq(trailerPhotos.id, id));
  }

  // ── Companies ──────────────────────────────────────────────────────
  async getCompany(id: string): Promise<Company | undefined> {
    const [company] = await db.select().from(companies).where(eq(companies.id, id));
    return company ?? undefined;
  }

  async createCompany(insertCompany: InsertCompany): Promise<Company> {
    const [company] = await db.insert(companies).values(insertCompany).returning();
    return company;
  }

  async updateCompany(id: string, data: Partial<InsertCompany>): Promise<Company | undefined> {
    const [company] = await db.update(companies).set(data).where(eq(companies.id, id)).returning();
    return company ?? undefined;
  }

  async listCompaniesAwaitingReview(): Promise<Company[]> {
    return db.select().from(companies).where(eq(companies.docsStatus, "submitted")).orderBy(companies.docsSubmittedAt);
  }

  /** The submission the admin looked at, and each file in it. Nothing when it changed since. */
  async markDocsReviewedIf(id: string, submittedAt: Date): Promise<Company | undefined> {
    return db.transaction(async (tx) => {
      const [company] = await tx.update(companies)
        .set({ docsStatus: "reviewed" })
        .where(and(eq(companies.id, id), eq(companies.docsStatus, "submitted"), eq(companies.docsSubmittedAt, submittedAt)))
        .returning();
      if (!company) return undefined;
      await tx.update(documents).set({ reviewedAt: new Date() })
        .where(and(eq(documents.companyId, id), eq(documents.isAdminOnly, false), isNull(documents.rentalId), isNull(documents.reviewedAt), lte(documents.createdAt, submittedAt)));
      return company;
    });
  }

  // ── Rental Applications ────────────────────────────────────────────
  async createRentalApplication(app: InsertRentalApplication): Promise<RentalApplication> {
    const [row] = await db.insert(rentalApplications).values(app).returning();
    return row;
  }

  async getRentalApplication(id: string): Promise<RentalApplication | undefined> {
    const [row] = await db.select().from(rentalApplications).where(eq(rentalApplications.id, id));
    return row ?? undefined;
  }

  async getRentalApplicationByRenterToken(renterToken: string): Promise<RentalApplication | undefined> {
    const [row] = await db
      .select()
      .from(rentalApplications)
      .where(eq(rentalApplications.renterToken, renterToken));
    return row ?? undefined;
  }

  async listRentalApplications(status?: string): Promise<RentalApplication[]> {
    if (status) {
      return db
        .select()
        .from(rentalApplications)
        .where(eq(rentalApplications.status, status))
        .orderBy(desc(rentalApplications.createdAt));
    }
    return db.select().from(rentalApplications).orderBy(desc(rentalApplications.createdAt));
  }

  async listRentalApplicationsByEmail(email: string): Promise<RentalApplication[]> {
    return db
      .select()
      .from(rentalApplications)
      .where(sql`lower(${rentalApplications.email}) = lower(${email})`)
      .orderBy(desc(rentalApplications.createdAt));
  }

  async updateRentalApplication(
    id: string,
    data: UpdateRentalApplication
  ): Promise<RentalApplication | undefined> {
    const [row] = await db
      .update(rentalApplications)
      .set(data)
      .where(eq(rentalApplications.id, id))
      .returning();
    return row ?? undefined;
  }

  // ── Rentals ────────────────────────────────────────────────────────
  async getRental(id: string): Promise<Rental | undefined> {
    const [row] = await db.select().from(rentals).where(eq(rentals.id, id));
    return row ?? undefined;
  }

  async getRentalBySubscriptionId(subscriptionId: string): Promise<Rental | undefined> {
    const [row] = await db.select().from(rentals).where(eq(rentals.stripeSubscriptionId, subscriptionId));
    return row ?? undefined;
  }

  async getRentalByPickupToken(token: string): Promise<Rental | undefined> {
    const [row] = await db.select().from(rentals).where(eq(rentals.pickupToken, token));
    return row ?? undefined;
  }

  async getRentalByReturnToken(token: string): Promise<Rental | undefined> {
    const [row] = await db.select().from(rentals).where(eq(rentals.returnToken, token));
    return row ?? undefined;
  }

  async listRentals(companyId?: string): Promise<Rental[]> {
    if (companyId) {
      return db
        .select()
        .from(rentals)
        .where(eq(rentals.companyId, companyId))
        .orderBy(desc(rentals.createdAt));
    }
    return db.select().from(rentals).orderBy(desc(rentals.createdAt));
  }

  async createRental(rental: InsertRental): Promise<Rental> {
    const [row] = await db.insert(rentals).values(rental).returning();
    return row;
  }

  async updateRental(id: string, data: UpdateRental): Promise<Rental | undefined> {
    const [row] = await db.update(rentals).set(data).where(eq(rentals.id, id)).returning();
    return row ?? undefined;
  }

  /** Undefined when the rental already records a subscription, this one included, so exactly one caller attaches it. */
  async attachSubscriptionIfUnset(id: string, subscriptionId: string, data: UpdateRental): Promise<Rental | undefined> {
    const [row] = await db.update(rentals)
      .set({ ...data, stripeSubscriptionId: subscriptionId })
      .where(and(eq(rentals.id, id), isNull(rentals.stripeSubscriptionId)))
      .returning();
    return row ?? undefined;
  }

  async updateRentalIfStatus(id: string, status: string, data: UpdateRental): Promise<Rental | undefined> {
    const [row] = await db.update(rentals)
      .set(data)
      .where(and(eq(rentals.id, id), eq(rentals.status, status)))
      .returning();
    return row ?? undefined;
  }

  async updateRentalIfCurrent(rental: Pick<Rental, "id" | "status" | "agreementVersion">, data: UpdateRental): Promise<Rental | undefined> {
    const [row] = await db.update(rentals).set(data).where(isCurrent(rental)).returning();
    return row ?? undefined;
  }

  async listRentalsByApplication(applicationId: string): Promise<Rental[]> {
    return db.select().from(rentals).where(eq(rentals.applicationId, applicationId)).orderBy(desc(rentals.createdAt));
  }

  async getOpenRentalForTrailer(trailerId: string): Promise<Rental | undefined> {
    const [row] = await db.select().from(rentals)
      .where(and(eq(rentals.trailerId, trailerId), notInArray(rentals.status, [...CLOSED_STATUSES])))
      .limit(1);
    return row ?? undefined;
  }

  async getOpenRentalsByTrailer(): Promise<Map<string, Rental>> {
    const rows = await db.select().from(rentals).where(notInArray(rentals.status, [...CLOSED_STATUSES]));
    return new Map(rows.map((r) => [r.trailerId, r]));
  }

  async updateRentalIfSubscription(id: string, subscriptionId: string, data: UpdateRental): Promise<Rental | undefined> {
    const [row] = await db.update(rentals)
      .set(data)
      .where(and(eq(rentals.id, id), eq(rentals.stripeSubscriptionId, subscriptionId)))
      .returning();
    return row ?? undefined;
  }

  async getRentalByFirstPayment(paymentIntentId: string): Promise<Rental | undefined> {
    const [rental] = await db.select().from(rentals).where(eq(rentals.stripeDepositIntentId, paymentIntentId));
    return rental;
  }

  async listRentalsByStripeCustomer(customerId: string): Promise<Rental[]> {
    return db.select().from(rentals).where(eq(rentals.stripeCustomerId, customerId));
  }

  async getRentalByOverdueInvoice(invoiceId: string): Promise<Rental | undefined> {
    const [rental] = await db.select().from(rentals).where(eq(rentals.overdueInvoiceId, invoiceId));
    return rental;
  }

  // ── Refunds and disputes ───────────────────────────────────────────
  async saveRentalAdjustment(data: typeof rentalAdjustments.$inferInsert): Promise<RentalAdjustment> {
    const [row] = await db.insert(rentalAdjustments).values(data).onConflictDoUpdate({
      target: rentalAdjustments.stripeId,
      set: { status: data.status, amount: data.amount, reason: data.reason ?? null, updatedAt: new Date() },
    }).returning();
    return row;
  }

  async listRentalAdjustments(rentalId?: string): Promise<RentalAdjustment[]> {
    return db.select().from(rentalAdjustments)
      .where(rentalId ? eq(rentalAdjustments.rentalId, rentalId) : undefined)
      .orderBy(rentalAdjustments.createdAt);
  }

  // ── Things that must happen once ───────────────────────────────────
  async claimOnce(id: string, type: string): Promise<"new" | "done" | "busy"> {
    const [won] = await db.insert(processedEvents).values({ id, type }).onConflictDoUpdate({
      target: processedEvents.id,
      set: { claimedAt: sql`now()` },
      // Left behind by a run that died, for example in a deploy.
      setWhere: sql`${processedEvents.processedAt} IS NULL AND ${processedEvents.claimedAt} < now() - interval '2 minutes'`,
    }).returning({ id: processedEvents.id });
    if (won) return "new";
    const [row] = await db.select({ processedAt: processedEvents.processedAt }).from(processedEvents).where(eq(processedEvents.id, id));
    return row?.processedAt ? "done" : "busy";
  }

  async finishOnce(id: string): Promise<void> {
    await db.update(processedEvents).set({ processedAt: sql`now()` }).where(eq(processedEvents.id, id));
  }

  async releaseOnce(id: string): Promise<void> {
    await db.delete(processedEvents).where(and(eq(processedEvents.id, id), isNull(processedEvents.processedAt)));
  }

  // ── Documents ──────────────────────────────────────────────────────
  async createDocument(doc: InsertDocument): Promise<Document> {
    const [row] = await db.insert(documents).values(doc).returning();
    return row;
  }

  async getDocument(id: string): Promise<Document | undefined> {
    const [row] = await db.select().from(documents).where(eq(documents.id, id));
    return row ?? undefined;
  }

  async getDocuments(companyId?: string, rentalId?: string): Promise<Document[]> {
    if (companyId) {
      return db
        .select()
        .from(documents)
        .where(eq(documents.companyId, companyId))
        .orderBy(desc(documents.createdAt));
    }
    if (rentalId) {
      return db
        .select()
        .from(documents)
        .where(eq(documents.rentalId, rentalId))
        .orderBy(desc(documents.createdAt));
    }
    return db.select().from(documents).orderBy(desc(documents.createdAt));
  }

  // ── Admin Notes ────────────────────────────────────────────────────
  async createAdminNote(note: InsertAdminNote): Promise<AdminNote> {
    const [row] = await db.insert(adminNotes).values(note).returning();
    return row;
  }

  async getAdminNotes(entityType: string, entityId: string): Promise<AdminNote[]> {
    return db
      .select()
      .from(adminNotes)
      .where(
        and(eq(adminNotes.entityType, entityType), eq(adminNotes.entityId, entityId))
      )
      .orderBy(desc(adminNotes.createdAt));
  }

  async deleteAdminNote(id: string): Promise<AdminNote | undefined> {
    const [row] = await db.delete(adminNotes).where(eq(adminNotes.id, id)).returning();
    return row ?? undefined;
  }

  async deleteDocument(id: string): Promise<void> {
    await db.delete(documents).where(eq(documents.id, id));
  }

  async deleteUnreviewedDocument(id: string): Promise<boolean> {
    const gone = await db.delete(documents).where(and(eq(documents.id, id), isNull(documents.reviewedAt))).returning({ id: documents.id });
    return gone.length > 0;
  }

  async getApplicationDocuments(applicationId: string): Promise<Document[]> {
    return db.select().from(documents)
      .where(and(eq(documents.applicationId, applicationId), isNull(documents.companyId)))
      .orderBy(desc(documents.createdAt));
  }

  async moveApplicationDocuments(applicationId: string, companyId: string): Promise<Document[]> {
    return db.update(documents).set({ companyId })
      .where(and(eq(documents.applicationId, applicationId), isNull(documents.companyId)))
      .returning();
  }

  // ── Audit Logs ─────────────────────────────────────────────────────
  async createAuditLog(log: InsertAuditLog): Promise<AuditLog> {
    const [row] = await db.insert(auditLogs).values(log).returning();
    return row;
  }

  async hasAuditLog(opts: { entityType: string; entityId: string; actionTypes?: string[]; metadata?: { key: string; value?: string } }): Promise<boolean> {
    const rows = await db
      .select({ actionType: auditLogs.actionType, metadata: auditLogs.metadata })
      .from(auditLogs)
      .where(and(eq(auditLogs.entityType, opts.entityType), eq(auditLogs.entityId, opts.entityId)));
    return rows.some((row) => {
      if (opts.actionTypes && !opts.actionTypes.includes(row.actionType)) return false;
      if (!opts.metadata) return true;
      try {
        const found = (JSON.parse(row.metadata ?? "{}") as Record<string, unknown>)[opts.metadata.key];
        return opts.metadata.value === undefined ? found !== undefined : found === opts.metadata.value;
      } catch {
        return false;
      }
    });
  }

  async getAuditLogs(entityType?: string, entityId?: string): Promise<AuditLog[]> {
    if (entityType && entityId) {
      return db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.entityType, entityType),
            eq(auditLogs.entityId, entityId)
          )
        )
        .orderBy(desc(auditLogs.createdAt));
    }
    return db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt));
  }

  async getAuditLogsFiltered(opts: {
    entityType?: string;
    entityId?: string;
    actionType?: string;
    userId?: string;
    from?: Date;
    to?: Date;
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ logs: AuditLog[]; total: number }> {
    const searchCondition = opts.search
      ? sql`lower(${auditLogs.description}) like ${"%" + opts.search.toLowerCase() + "%"}`
      : undefined;

    const whereClause = and(
      opts.entityType ? eq(auditLogs.entityType, opts.entityType) : undefined,
      opts.entityId ? eq(auditLogs.entityId, opts.entityId) : undefined,
      opts.actionType ? eq(auditLogs.actionType, opts.actionType) : undefined,
      opts.userId ? eq(auditLogs.userId, opts.userId) : undefined,
      opts.from ? gte(auditLogs.createdAt, opts.from) : undefined,
      opts.to ? lte(auditLogs.createdAt, opts.to) : undefined,
      searchCondition,
    );

    const [countResult, rows] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(auditLogs)
        .where(whereClause),
      db
        .select()
        .from(auditLogs)
        .where(whereClause)
        .orderBy(desc(auditLogs.createdAt))
        .limit(opts.limit ?? 100)
        .offset(opts.offset ?? 0),
    ]);

    return { logs: rows, total: countResult[0]?.count ?? 0 };
  }

  // ── Engine Hour Entries ────────────────────────────────────────────
  async createEngineHourEntry(entry: typeof engineHourEntries.$inferInsert): Promise<EngineHourEntry> {
    const [row] = await db.insert(engineHourEntries).values(entry).returning();
    return row;
  }

  async getEngineHourEntries(rentalId: string): Promise<EngineHourEntry[]> {
    return db
      .select()
      .from(engineHourEntries)
      .where(eq(engineHourEntries.rentalId, rentalId))
      .orderBy(desc(engineHourEntries.createdAt));
  }

  async getLatestEngineHourEntry(rentalId: string, since?: Date | null): Promise<EngineHourEntry | undefined> {
    const [row] = await db
      .select()
      .from(engineHourEntries)
      .where(and(eq(engineHourEntries.rentalId, rentalId), since ? gt(engineHourEntries.createdAt, since) : undefined))
      .orderBy(desc(engineHourEntries.createdAt))
      .limit(1);
    return row ?? undefined;
  }

  async updateEngineHourEntry(id: string, data: Partial<typeof engineHourEntries.$inferInsert>): Promise<EngineHourEntry | undefined> {
    const [row] = await db
      .update(engineHourEntries)
      .set(data)
      .where(eq(engineHourEntries.id, id))
      .returning();
    return row ?? undefined;
  }

  // ── Driver Applications ─────────────────────────────────────────────
  async createDriverApplication(data: typeof driverApplications.$inferInsert): Promise<DriverApplication> {
    const [row] = await db.insert(driverApplications).values(data).returning();
    return row;
  }

  async getDriverApplication(id: string): Promise<DriverApplication | undefined> {
    const [row] = await db.select().from(driverApplications).where(eq(driverApplications.id, id));
    return row ?? undefined;
  }

  async listDriverApplications(status?: string): Promise<DriverApplication[]> {
    if (status) {
      return db
        .select()
        .from(driverApplications)
        .where(eq(driverApplications.status, status))
        .orderBy(desc(driverApplications.createdAt));
    }
    return db.select().from(driverApplications).orderBy(desc(driverApplications.createdAt));
  }

  async updateDriverApplication(id: string, data: Partial<typeof driverApplications.$inferInsert>): Promise<DriverApplication | undefined> {
    const [row] = await db
      .update(driverApplications)
      .set(data)
      .where(eq(driverApplications.id, id))
      .returning();
    return row ?? undefined;
  }

  // ── Check-in Photos ────────────────────────────────────────────────
  async createCheckinPhoto(data: typeof checkinPhotos.$inferInsert): Promise<CheckinPhoto> {
    const [row] = await db.insert(checkinPhotos).values(data).returning();
    return row;
  }

  async getCheckinPhoto(id: string): Promise<CheckinPhoto | undefined> {
    const [row] = await db.select().from(checkinPhotos).where(eq(checkinPhotos.id, id));
    return row ?? undefined;
  }

  async getCheckinPhotos(rentalId: string): Promise<CheckinPhoto[]> {
    return db
      .select()
      .from(checkinPhotos)
      .where(eq(checkinPhotos.rentalId, rentalId))
      .orderBy(checkinPhotos.createdAt);
  }

  // ── Contacts ────────────────────────────────────────────────────────
  async createContact(data: InsertContact): Promise<Contact> {
    const [row] = await db.insert(contacts).values(data).returning();
    return row;
  }

  async listContacts(status?: string): Promise<Contact[]> {
    if (status) {
      return db.select().from(contacts).where(eq(contacts.status, status)).orderBy(contacts.createdAt);
    }
    return db.select().from(contacts).orderBy(contacts.createdAt);
  }

  async updateContactStatus(id: string, status: string): Promise<Contact | undefined> {
    const [row] = await db.update(contacts).set({ status }).where(eq(contacts.id, id)).returning();
    return row ?? undefined;
  }

  // ── Testimonials ────────────────────────────────────────────────────
  async listTestimonials(activeOnly = true): Promise<Testimonial[]> {
    if (activeOnly) {
      return db
        .select()
        .from(testimonials)
        .where(eq(testimonials.isActive, true))
        .orderBy(testimonials.displayOrder);
    }
    return db.select().from(testimonials).orderBy(testimonials.displayOrder);
  }

  async createTestimonial(data: InsertTestimonial): Promise<Testimonial> {
    const [row] = await db.insert(testimonials).values(data).returning();
    return row;
  }

  async updateTestimonial(id: string, data: Partial<InsertTestimonial>): Promise<Testimonial | undefined> {
    const [row] = await db.update(testimonials).set(data).where(eq(testimonials.id, id)).returning();
    return row ?? undefined;
  }

  async deleteTestimonial(id: string): Promise<void> {
    await db.delete(testimonials).where(eq(testimonials.id, id));
  }

  // ── Site Content ────────────────────────────────────────────────────
  async getSiteContent(key: string): Promise<string | undefined> {
    const [row] = await db.select().from(siteContent).where(eq(siteContent.key, key));
    return row?.value;
  }

  async setSiteContent(key: string, value: string): Promise<void> {
    await db
      .insert(siteContent)
      .values({ key, value })
      .onConflictDoUpdate({ target: siteContent.key, set: { value, updatedAt: new Date() } });
  }

  async getAllSiteContent(): Promise<SiteContent[]> {
    return db.select().from(siteContent);
  }

  // ── Password Reset ──────────────────────────────────────────────────
  async getUserByResetToken(token: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.passwordResetToken, token));
    return user ?? undefined;
  }

  // ── Email Logs ──────────────────────────────────────────────────────
  async createEmailLog(data: { recipient: string; sender?: string; subject: string; template: string; entityType?: string; entityId?: string; status: string; error?: string }): Promise<void> {
    await db.insert(emailLogs).values({
      recipient: data.recipient,
      sender: data.sender ?? null,
      subject: data.subject,
      template: data.template,
      entityType: data.entityType ?? null,
      entityId: data.entityId ?? null,
      status: data.status,
      error: data.error ?? null,
    });
  }

  /** When emails of this kind left for this address. Refused ones are left out. */
  async emailsSentSince(recipient: string, template: string, since: Date): Promise<Date[]> {
    const rows = await db.select({ at: emailLogs.sentAt }).from(emailLogs)
      .where(and(eq(emailLogs.recipient, recipient), eq(emailLogs.template, template), eq(emailLogs.status, "sent"), gte(emailLogs.sentAt, since)));
    return rows.map((r) => r.at);
  }

  async getEmailLogs(opts?: { entityType?: string; entityId?: string; limit?: number }): Promise<EmailLog[]> {
    const conditions = [];
    if (opts?.entityType) conditions.push(eq(emailLogs.entityType, opts.entityType));
    if (opts?.entityId) conditions.push(eq(emailLogs.entityId, opts.entityId));
    const query = db.select().from(emailLogs).orderBy(desc(emailLogs.sentAt));
    if (conditions.length > 0) {
      return query.where(and(...conditions)).limit(opts?.limit ?? 200);
    }
    return query.limit(opts?.limit ?? 200);
  }

  // ── Job Listings ────────────────────────────────────────────────────
  async listJobListings(activeOnly = true): Promise<JobListing[]> {
    if (activeOnly) {
      return db
        .select()
        .from(jobListings)
        .where(eq(jobListings.status, "active"))
        .orderBy(jobListings.displayOrder, desc(jobListings.createdAt));
    }
    return db.select().from(jobListings).orderBy(jobListings.displayOrder, desc(jobListings.createdAt));
  }

  async getJobListing(id: string): Promise<JobListing | undefined> {
    const [row] = await db.select().from(jobListings).where(eq(jobListings.id, id));
    return row ?? undefined;
  }

  async createJobListing(data: InsertJobListing): Promise<JobListing> {
    const [row] = await db.insert(jobListings).values(data).returning();
    return row;
  }

  async updateJobListing(id: string, data: Partial<InsertJobListing>): Promise<JobListing | undefined> {
    const [row] = await db.update(jobListings).set(data).where(eq(jobListings.id, id)).returning();
    return row ?? undefined;
  }

  async deleteJobListing(id: string): Promise<void> {
    await db.delete(jobListings).where(eq(jobListings.id, id));
  }

  // ── Marketing suppressions ─────────────────────────────────────────
  // Upsert: repeated unsubscribes keep the first created_at and source.
  async addMarketingSuppression(email: string, source: string): Promise<boolean> {
    const inserted = await db.insert(marketingSuppressions)
      .values({ email: email.trim().toLowerCase(), source })
      .onConflictDoNothing()
      .returning({ email: marketingSuppressions.email });
    return inserted.length > 0;
  }

  async isMarketingSuppressed(email: string): Promise<boolean> {
    const [row] = await db.select({ email: marketingSuppressions.email })
      .from(marketingSuppressions)
      .where(eq(marketingSuppressions.email, email.trim().toLowerCase()));
    return !!row;
  }
}

export const storage = new DatabaseStorage();
