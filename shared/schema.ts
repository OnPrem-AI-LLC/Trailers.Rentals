import { sql, relations } from "drizzle-orm";
import { pgTable, text, varchar, timestamp, boolean, integer, uniqueIndex, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

// ── Users ──────────────────────────────────────────────────────────────
export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  username: text("username").notNull().unique(), // stores email address
  password: text("password").notNull(),
  firstName: text("first_name").notNull().default(""),
  lastName: text("last_name").notNull().default(""),
  role: text("role").notNull().default("renter"), // "admin" | "renter"
  companyId: varchar("company_id"),
  isActive: boolean("is_active").notNull().default(true),
  inviteToken: varchar("invite_token"),
  inviteExpiry: timestamp("invite_expiry"),
  passwordResetToken: varchar("password_reset_token"),
  passwordResetExpiry: timestamp("password_reset_expiry"),
  ageConfirmedAt: timestamp("age_confirmed_at"), // when the account holder attested to being 18+
  // Set once the person has opened a link sent to this address. Until then the
  // account sees no application, company or rental: anyone can type any email.
  emailVerifiedAt: timestamp("email_verified_at"),
  emailVerificationToken: varchar("email_verification_token"),
  emailVerificationExpiry: timestamp("email_verification_expiry"),
  marketingOptOutAt: timestamp("marketing_opt_out_at"), // set by /unsubscribe; blocks marketing email only
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Companies ──────────────────────────────────────────────────────────
export const companies = pgTable("companies", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  ownerName: text("owner_name").notNull(),
  authorizedUser: text("authorized_user"),
  email: text("email").notNull(),
  mcNumber: text("mc_number"),
  dotNumber: text("dot_number"),
  phone: text("phone").notNull(),
  address: text("address"),
  driverLicenseNumber: text("driver_license_number"),
  adminOverrideFields: text("admin_override_fields"),
  // Document submission lifecycle: renter uploads files, then explicitly submits
  // for review. "not_submitted" -> "submitted" -> "reviewed". Re-uploading after
  // submit flips back to "submitted" so the admin is re-notified (option B).
  docsStatus: text("docs_status").notNull().default("not_submitted"), // "not_submitted" | "submitted" | "reviewed"
  docsSubmittedAt: timestamp("docs_submitted_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Trailers ───────────────────────────────────────────────────────────
export const trailers = pgTable("trailers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  unitNumber: text("unit_number"),
  vin: text("vin").unique(),
  type: text("type").notNull(), // "reefer" | "dry_van" | "flatbed" | "chassis" | "specialized" | "tractor" | "box_truck" | "trailer_jockey"
  make: text("make"),
  model: text("model"),
  year: text("year"),
  priceMonthly: integer("price_monthly").notNull().default(150000), // in cents ($1,500)
  engineHourRate: integer("engine_hour_rate"), // cents per hour, reefers only; null = hours included in the monthly rate (the policy since Nov 2026)
  status: text("status").notNull().default("available"), // "available" | "rented" | "maintenance" | "inactive"
  description: text("description"),
  features: text("features"), // JSON array of feature strings
  location: text("location"), // yard/city location, e.g. "Inwood, WV" (YARD.listingLocation)
  registrationUrl: text("registration_url"), // admin-only document
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_trailers_status").on(table.status),
]);

// ── Trailer Photos ─────────────────────────────────────────────────────
export const trailerPhotos = pgTable("trailer_photos", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  trailerId: varchar("trailer_id").notNull(),
  url: text("url").notNull(),
  isPrimary: boolean("is_primary").notNull().default(false),
  displayOrder: integer("display_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Rental Applications ────────────────────────────────────────────────
export const rentalApplications = pgTable("rental_applications", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  trailerId: varchar("trailer_id").notNull(),
  companyId: varchar("company_id"), // set after approval, links to companies table
  companyName: text("company_name").notNull(),
  ownerName: text("owner_name").notNull(),
  authorizedUser: text("authorized_user"),
  email: text("email").notNull(),
  mcNumber: text("mc_number"),
  dotNumber: text("dot_number").notNull(),
  phone: text("phone").notNull(),
  intendedUse: text("intended_use").notNull(),
  intendedUseDetails: text("intended_use_details"),
  servicePlan: boolean("service_plan").notNull().default(false), // asked for the optional Service Plan (shared/pricing.ts)
  status: text("status").notNull().default("pending"), // "pending" | "approved" | "rejected" | "needs_info"
  adminNotes: text("admin_notes"), // the renter sees this as the reason once the application is rejected
  saferData: text("safer_data"), // JSON string from FMCSA
  adminToken: varchar("admin_token").unique(), // unused since 2026-12-22: the review link now needs an admin login
  renterToken: varchar("renter_token").unique(), // token used for renter response page
  ageConfirmedAt: timestamp("age_confirmed_at"), // applicant attested to being 18+ at submission
  archivedAt: timestamp("archived_at"), // hidden from the admin list; nothing is removed
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_rental_applications_status").on(table.status),
]);

// ── Rentals ────────────────────────────────────────────────────────────
export const rentals = pgTable("rentals", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  applicationId: varchar("application_id"),
  trailerId: varchar("trailer_id").notNull(),
  companyId: varchar("company_id").notNull(),
  userId: varchar("user_id"),
  status: text("status").notNull().default("pending_agreement"),
  // "pending_agreement" | "pending_payment" | "active" | "active_in_use" | "completed" | "cancelled"
  startDate: timestamp("start_date"), // the paid 30 days count from here; set when the first pickup is confirmed (on rentals paid before 2026-12-23, when the payment came in)
  endDate: timestamp("end_date"),
  pickupDate: timestamp("pickup_date"),
  agreementSignedAt: timestamp("agreement_signed_at"),
  agreementUrl: text("agreement_url"),
  signatureUrl: text("signature_url"),
  signedByName: text("signed_by_name"),
  pickupToken: varchar("pickup_token").unique(),
  pickupConfirmedAt: timestamp("pickup_confirmed_at"), // of the trailer on the rental now; a swap clears it
  pickedUpAt: timestamp("picked_up_at"), // the first pickup; a swap keeps it. Until it is set, a cancellation refunds everything
  returnToken: varchar("return_token").unique(),
  returnConfirmedAt: timestamp("return_confirmed_at"), // an admin saw the trailer back at the yard
  // The renter says it is back. Changes nothing else: only an admin's confirmation closes the rental.
  returnReportedAt: timestamp("return_reported_at"),
  returnReportedBy: varchar("return_reported_by"),
  noticeGivenAt: timestamp("notice_given_at"), // the renter's notice while there was no subscription; otherwise subscription_cancel_requested_at
  monthlyRate: integer("monthly_rate").notNull(), // in cents, the trailer rent alone
  servicePlanMonthly: integer("service_plan_monthly").notNull().default(0), // cents per month for the optional Service Plan; 0 when not taken
  // A higher rate or an added Service Plan on an active rental, billed once the renter signs. Null when nothing waits.
  pendingMonthlyRate: integer("pending_monthly_rate"),
  pendingServicePlanMonthly: integer("pending_service_plan_monthly"),
  depositPaid: boolean("deposit_paid").notNull().default(false), // the whole first payment was received
  firstPaymentAt: timestamp("first_payment_at"), // null on rentals paid before 2026-12-23
  // What was actually collected, in cents. Refunds use deposit_amount, never the
  // current rate. Null on a rental paid before 2026-12-22, whose signed
  // agreement states its own (two-month) refundable deposit.
  depositAmount: integer("deposit_amount"), // the refundable part
  firstPaymentAmount: integer("first_payment_amount"), // rent + deposit + plan
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  stripeDepositIntentId: text("stripe_deposit_intent_id"), // active deposit PaymentIntent (reused to prevent duplicates)
  // Proof of consent to automatic monthly renewal, recorded before the Stripe
  // Checkout session is created. The version ties the consent to the exact
  // wording shown (shared/renewal.ts).
  renewalConsentAt: timestamp("renewal_consent_at"),
  renewalTermsVersion: text("renewal_terms_version"),
  // Renter-initiated cancellation: billing continues to the period end, then stops.
  // The rental is NOT ended when these are set; only when the period actually ends.
  subscriptionCancelRequestedAt: timestamp("subscription_cancel_requested_at"),
  subscriptionEndsAt: timestamp("subscription_ends_at"),
  // Goes up when the trailer, rate or Service Plan changes. A signature names the
  // version it was given for, so nobody signs terms they did not see.
  agreementVersion: integer("agreement_version").notNull().default(1),
  agreementSentAt: timestamp("agreement_sent_at"), // the renter was last emailed a link to sign
  agreementResignRequestedAt: timestamp("agreement_resign_requested_at"), // an active rental's terms changed; cleared by the new signature
  // Check-in photos and engine-hour readings from before this belong to the previous trailer.
  trailerSwappedAt: timestamp("trailer_swapped_at"),
  cancelledAt: timestamp("cancelled_at"),
  cancelReason: text("cancel_reason"), // internal
  // The renter asked to cancel before the pickup. An admin does it.
  cancelRequestedAt: timestamp("cancel_requested_at"),
  cancelRequestNote: text("cancel_request_note"),
  cancelWhenBillingEnds: boolean("cancel_when_billing_ends").notNull().default(false), // an admin chose to cancel at the end of the paid period
  depositSettledAt: timestamp("deposit_settled_at"), // an admin recorded what happened to the deposit after the rental closed
  archivedAt: timestamp("archived_at"), // hidden from the admin list; nothing is removed
  // The optional reserve fee (RESERVE_FEE_CENTS in shared/pricing.ts), paid before the first payment and taken off it.
  reserveFeeAmount: integer("reserve_fee_amount"), // cents paid; null until it is
  reservePaidAt: timestamp("reserve_paid_at"), // stays when the fee is refunded: a rental is reserved once
  reservedUntil: timestamp("reserved_until"), // the rest is due by then, or the hold lapses (server/rental-service.ts)
  reserveReminderSentAt: timestamp("reserve_reminder_sent_at"),
  reserveLapsedAt: timestamp("reserve_lapsed_at"), // the hold ran out unpaid, which cancelled the rental; the fee is kept
  reserveIntentId: text("reserve_intent_id"), // its Stripe payment, open or paid
  reserveFeeRefundDueAt: timestamp("reserve_fee_refund_due_at"), // an admin cancelled and chose to give the fee back; cleared once it went back
  // An invoice Stripe could not collect (server/payment-overdue.ts). Cleared when it is paid or voided.
  paymentOverdueSince: timestamp("payment_overdue_since"),
  overdueInvoiceId: text("overdue_invoice_id"),
  overdueAmount: integer("overdue_amount"), // cents still owed on that invoice
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  // Prevent double-booking: only one non-terminal rental per trailer.
  // Production gets it from server/schema-sync.ts; keep the name and condition the same there.
  uniqueIndex("idx_rentals_one_active_per_trailer")
    .on(table.trailerId)
    .where(sql`status NOT IN ('completed', 'cancelled')`),
  index("idx_rentals_status").on(table.status),
  index("idx_rentals_company").on(table.companyId),
]);

// ── Refunds and disputes ───────────────────────────────────────────────
// What Stripe reports about money going back (server/refunds.ts). One row per
// Stripe refund or dispute, kept at its latest status.
export const rentalAdjustments = pgTable("rental_adjustments", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  rentalId: varchar("rental_id").notNull(),
  kind: text("kind").notNull(), // "refund" | "dispute"
  stripeId: text("stripe_id").notNull(),
  chargeId: text("charge_id"),
  paymentIntentId: text("payment_intent_id"),
  amount: integer("amount").notNull(), // cents
  part: text("part").notNull(), // "deposit" | "first_payment" | "monthly" | "other" (shared/refund-rules.ts)
  status: text("status").notNull(), // Stripe's own word
  reason: text("reason"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("idx_rental_adjustments_stripe_id").on(table.stripeId),
  index("idx_rental_adjustments_rental").on(table.rentalId),
]);

// ── Things that must happen once ───────────────────────────────────────
// Stripe event ids, and the ids of admin requests that charge somebody.
// `processed_at` is null while one is being worked on.
export const processedEvents = pgTable("processed_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  claimedAt: timestamp("claimed_at").defaultNow().notNull(),
  processedAt: timestamp("processed_at"),
});

// ── Engine Hour Entries ────────────────────────────────────────────────
export const engineHourEntries = pgTable("engine_hour_entries", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  rentalId: varchar("rental_id").notNull(),
  currentReading: integer("current_reading").notNull(),
  previousReading: integer("previous_reading"),
  hoursUsed: integer("hours_used"),
  rateAtTime: integer("rate_at_time"),
  calculatedCharge: integer("calculated_charge"),
  entryType: text("entry_type").notNull().default("renter_submitted"),
  enteredBy: varchar("entered_by"),
  notes: text("notes"),
  stripeInvoiceItemId: text("stripe_invoice_item_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Documents ──────────────────────────────────────────────────────────
export const documents = pgTable("documents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  companyId: varchar("company_id"),
  rentalId: varchar("rental_id"),
  applicationId: varchar("application_id"), // attached to this application; company_id stays null until it is approved
  type: text("type").notNull(), // "coi" | "certificate_of_authority" | "drivers_license" | "registration" | "agreement" | "signature"; with a rental_id, the last two are superseded copies
  url: text("url").notNull(),
  fileName: text("file_name").notNull(),
  isAdminOnly: boolean("is_admin_only").notNull().default(false),
  uploadedBy: varchar("uploaded_by"),
  reviewedAt: timestamp("reviewed_at"), // staff approved it, or uploaded it; from then on the renter cannot remove it
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Admin Notes ────────────────────────────────────────────────────────
// Notes attached to applications, rentals, or companies by admin staff, and the
// message thread between renter and admin (questions, replies, rental messages).
// Anything returned to a renter must go through sharedNotes() in server/routes.ts.
export const adminNotes = pgTable("admin_notes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  authorId: varchar("author_id").notNull(), // admin user who wrote it
  entityType: text("entity_type").notNull(), // "rental_application" | "rental" | "company" | "trailer"
  entityId: varchar("entity_id").notNull(),
  body: text("body").notNull(),
  isPinned: boolean("is_pinned").notNull().default(false),
  isShared: boolean("is_shared").notNull().default(false), // true: the renter sees it. Internal unless somebody says otherwise.
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_admin_notes_entity").on(table.entityType, table.entityId),
]);

// ── Audit Logs ─────────────────────────────────────────────────────────
export const auditLogs = pgTable("audit_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id"),
  actionType: text("action_type").notNull(),
  entityType: text("entity_type"),
  entityId: varchar("entity_id"),
  description: text("description").notNull(),
  metadata: text("metadata"), // JSON string
  ipAddress: text("ip_address"),
  isAdminEntry: boolean("is_admin_entry").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Check-in Photos ───────────────────────────────────────────────────
export const checkinPhotos = pgTable("checkin_photos", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  rentalId: varchar("rental_id").notNull(),
  url: text("url").notNull(),
  label: text("label"), // e.g. "front", "rear", "left", "right"
  uploadedBy: varchar("uploaded_by"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Driver Applications ────────────────────────────────────────────────
export const driverApplications = pgTable("driver_applications", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  fullName: text("full_name").notNull(),
  email: text("email").notNull(),
  phone: text("phone").notNull(),
  cdlNumber: text("cdl_number").notNull(),
  cdlState: text("cdl_state").notNull(),
  cdlClass: text("cdl_class").notNull(), // "A" | "B" | "C"
  yearsExperience: integer("years_experience").notNull(),
  freightTypes: text("freight_types"), // JSON string array
  desiredPosition: text("desired_position"), // "otr" | "regional" | "local"
  hasTwic: boolean("has_twic").notNull().default(false),
  hasHazmat: boolean("has_hazmat").notNull().default(false),
  hasTanker: boolean("has_tanker").notNull().default(false),
  jobListingId: varchar("job_listing_id"),
  jobListingTitle: text("job_listing_title"),
  references: text("refs"), // free-form text (column is named "refs" to avoid SQL reserved word)
  coverLetter: text("cover_letter"),
  resumeUrl: text("resume_url"),
  status: text("status").notNull().default("pending"), // "pending" | "reviewed" | "interview" | "hired" | "rejected"
  adminNotes: text("admin_notes"),
  ageConfirmedAt: timestamp("age_confirmed_at"), // applicant attested to being 18+ at submission
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Relations ──────────────────────────────────────────────────────────
export const usersRelations = relations(users, ({ one }) => ({
  company: one(companies, { fields: [users.companyId], references: [companies.id] }),
}));

export const trailersRelations = relations(trailers, ({ many }) => ({
  photos: many(trailerPhotos),
}));

export const trailerPhotosRelations = relations(trailerPhotos, ({ one }) => ({
  trailer: one(trailers, { fields: [trailerPhotos.trailerId], references: [trailers.id] }),
}));

// ── Insert Schemas ─────────────────────────────────────────────────────
// Age attestation sent by signup, invite registration and the two public
// application forms. The server turns a `true` into an age_confirmed_at
// timestamp; the body field itself is never stored.
export const ageConfirmedSchema = z.literal(true, {
  errorMap: () => ({ message: "You must confirm you are 18 or older" }),
});

export const insertUserSchema = createInsertSchema(users).omit({
  id: true,
  createdAt: true,
  inviteToken: true,
  inviteExpiry: true,
  emailVerifiedAt: true,
  emailVerificationToken: true,
  emailVerificationExpiry: true,
  ageConfirmedAt: true,
  marketingOptOutAt: true,
});

export const loginSchema = z.object({
  username: z.string().email("Valid email required"),
  password: z.string().min(1, "Password required"),
});

export const insertTrailerSchema = createInsertSchema(trailers).omit({
  id: true,
  createdAt: true,
}).extend({
  vin: z.string().min(1, "VIN is required"),
  type: z.string().min(1, "Trailer type is required"),
  priceMonthly: z.number().min(1, "Price is required"),
  engineHourRate: z.number().int().min(0).max(100000).nullable().optional(), // 0–$1000/hr in cents
});

export const insertTrailerPhotoSchema = createInsertSchema(trailerPhotos).omit({
  id: true,
  createdAt: true,
});

export const insertCompanySchema = createInsertSchema(companies).omit({
  id: true,
  createdAt: true,
});

export const insertRentalApplicationSchema = createInsertSchema(rentalApplications).omit({
  id: true,
  companyId: true, // set on approval; from the public form it would claim another company
  renterToken: true,
  createdAt: true,
  status: true,
  adminNotes: true,
  saferData: true,
  adminToken: true,
  ageConfirmedAt: true,
  archivedAt: true,
}).extend({
  ageConfirmed: ageConfirmedSchema,
  servicePlan: z.boolean().optional().default(false),
  companyName: z.string().min(1, "Company name is required"),
  ownerName: z.string().min(1, "Owner name is required"),
  email: z.string().email("Valid email required"),
  dotNumber: z.string().min(1, "DOT number is required"),
  phone: z.string().min(1, "Phone number is required"),
  intendedUse: z.string().min(1, "Intended use is required"),
});

export const insertAdminNoteSchema = createInsertSchema(adminNotes).omit({
  id: true,
  createdAt: true,
}).extend({
  body: z.string().min(1, "Note body is required"),
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  authorId: z.string().min(1),
});

export const insertDocumentSchema = createInsertSchema(documents).omit({
  id: true,
  createdAt: true,
});

export const insertAuditLogSchema = createInsertSchema(auditLogs).omit({
  id: true,
  createdAt: true,
});

export const insertDriverApplicationSchema = createInsertSchema(driverApplications).omit({
  id: true,
  createdAt: true,
  status: true,
  adminNotes: true,
  resumeUrl: true,
  ageConfirmedAt: true,
}).extend({
  ageConfirmed: ageConfirmedSchema,
  fullName: z.string().min(2, "Full name required"),
  email: z.string().email("Valid email required"),
  phone: z.string().min(7, "Phone required"),
  cdlNumber: z.string().min(1, "CDL number required"),
  cdlState: z.string().length(2, "2-letter state code required"),
  cdlClass: z.enum(["A", "B", "C"]),
  yearsExperience: z.number().int().min(0).max(60),
  desiredPosition: z.enum(["otr", "regional", "local"]).optional(),
  coverLetter: z.string().max(2000).optional(),
  references: z.string().max(1000).optional(),
});

export const insertEngineHourEntrySchema = createInsertSchema(engineHourEntries).omit({
  id: true,
  createdAt: true,
  previousReading: true,
  hoursUsed: true,
  rateAtTime: true,
  calculatedCharge: true,
  stripeInvoiceItemId: true,
}).extend({
  currentReading: z.number().int().min(0, "Reading must be 0 or greater"),
  notes: z.string().max(500).optional(),
});

// ── Contacts ───────────────────────────────────────────────────────────
export const contacts = pgTable("contacts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  email: text("email").notNull(),
  phone: text("phone"),
  subject: text("subject").notNull(),
  message: text("message").notNull(),
  status: text("status").notNull().default("new"), // "new" | "read" | "replied"
  createdAt: timestamp("created_at").defaultNow().notNull(),
});
export const insertContactSchema = createInsertSchema(contacts).omit({ id: true, status: true, createdAt: true });
export type InsertContact = z.infer<typeof insertContactSchema>;
export type Contact = typeof contacts.$inferSelect;

// ── Testimonials ────────────────────────────────────────────────────────
export const testimonials = pgTable("testimonials", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  customerName: text("customer_name").notNull(),
  companyName: text("company_name"),
  quote: text("quote").notNull(),
  videoUrl: text("video_url"),
  rating: integer("rating").notNull().default(5),
  isActive: boolean("is_active").notNull().default(true),
  displayOrder: integer("display_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});
export const insertTestimonialSchema = createInsertSchema(testimonials).omit({ id: true, createdAt: true }).extend({
  rating: z.number().int().min(1).max(5).default(5),
});
export type InsertTestimonial = z.infer<typeof insertTestimonialSchema>;
export type Testimonial = typeof testimonials.$inferSelect;

// ── Site Content ────────────────────────────────────────────────────────
export const siteContent = pgTable("site_content", {
  key: varchar("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
export type SiteContent = typeof siteContent.$inferSelect;

// ── Job Listings ─────────────────────────────────────────────────────────
export const jobListings = pgTable("job_listings", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  title: text("title").notNull(),
  location: text("location").notNull(),
  description: text("description").notNull(),
  type: text("type").notNull().default("full-time"), // "full-time" | "part-time" | "contract"
  status: text("status").notNull().default("active"), // "active" | "inactive"
  displayOrder: integer("display_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});
export const insertJobListingSchema = createInsertSchema(jobListings).omit({ id: true, createdAt: true }).extend({
  title: z.string().min(1, "Title required"),
  location: z.string().min(1, "Location required"),
  description: z.string().min(1, "Description required"),
  type: z.enum(["full-time", "part-time", "contract"]).default("full-time"),
  status: z.enum(["active", "inactive"]).default("active"),
});
export type InsertJobListing = z.infer<typeof insertJobListingSchema>;
export type JobListing = typeof jobListings.$inferSelect;

// ── Email Logs ───────────────────────────────────────────────────────────
export const emailLogs = pgTable("email_logs", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  recipient: text("recipient").notNull(),
  sender: text("sender"),
  subject: text("subject").notNull(),
  template: text("template").notNull(),
  entityType: text("entity_type"),
  entityId: varchar("entity_id"),
  status: text("status").notNull().default("sent"), // "sent" | "failed" | "skipped"
  error: text("error"),
  sentAt: timestamp("sent_at").defaultNow().notNull(),
});
export type EmailLog = typeof emailLogs.$inferSelect;

// ── Marketing Suppressions ───────────────────────────────────────────────
// Every unsubscribe lands here, keyed by lowercased email, whether or not a
// user row exists for the address. sendMarketing checks this table before
// users.marketing_opt_out_at, so an opt-out survives account deletion and
// covers addresses that only ever appeared on an application.
export const marketingSuppressions = pgTable("marketing_suppressions", {
  email: text("email").primaryKey(), // always stored lowercased
  createdAt: timestamp("created_at").defaultNow().notNull(),
  source: text("source"), // "unsubscribe_page" | "one_click_post" | "admin" | ...
});
export const insertMarketingSuppressionSchema = createInsertSchema(marketingSuppressions).omit({ createdAt: true }).extend({
  email: z.string().email(),
});
export type InsertMarketingSuppression = z.infer<typeof insertMarketingSuppressionSchema>;
export type MarketingSuppression = typeof marketingSuppressions.$inferSelect;

// ── Types ──────────────────────────────────────────────────────────────
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;
export type InsertTrailer = z.infer<typeof insertTrailerSchema>;
export type Trailer = typeof trailers.$inferSelect;
export type InsertTrailerPhoto = z.infer<typeof insertTrailerPhotoSchema>;
export type TrailerPhoto = typeof trailerPhotos.$inferSelect;
export type InsertCompany = z.infer<typeof insertCompanySchema>;
export type Company = typeof companies.$inferSelect;
export type InsertRentalApplication = z.infer<typeof insertRentalApplicationSchema>;
export type RentalApplication = typeof rentalApplications.$inferSelect;
export type RentalAdjustment = typeof rentalAdjustments.$inferSelect;
export type Rental = typeof rentals.$inferSelect;
export type InsertAdminNote = z.infer<typeof insertAdminNoteSchema>;
export type AdminNote = typeof adminNotes.$inferSelect;
export type InsertDocument = z.infer<typeof insertDocumentSchema>;
export type Document = typeof documents.$inferSelect;
export type InsertAuditLog = z.infer<typeof insertAuditLogSchema>;
export type AuditLog = typeof auditLogs.$inferSelect;
export type InsertEngineHourEntry = z.infer<typeof insertEngineHourEntrySchema>;
export type EngineHourEntry = typeof engineHourEntries.$inferSelect;
export type InsertDriverApplication = z.infer<typeof insertDriverApplicationSchema>;
export type DriverApplication = typeof driverApplications.$inferSelect;
export type CheckinPhoto = typeof checkinPhotos.$inferSelect;

// Trailer with photos joined
export type TrailerWithPhotos = Trailer & { photos: TrailerPhoto[] };

// What the public (unauthenticated) trailer endpoints serve: no full VIN, no
// registration document, features already parsed. Only available units are
// ever served in this shape. Built by server/public-trailers.ts.
export type PublicTrailer = Omit<TrailerWithPhotos, "vin" | "registrationUrl" | "features"> & {
  vinLast6: string | null;
  features: string[];
};
