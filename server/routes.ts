import type { Express, Request, Response } from "express";
import { createServer, type Server } from "http";
import multer from "multer";
import QRCode from "qrcode";
import { storage } from "./storage";
import type Stripe from 'stripe';
import { getUncachableStripeClient, getStripePublishableKey } from "./stripeClient";
import {
  insertRentalApplicationSchema,
  insertTrailerSchema,
  insertTrailerPhotoSchema,
  loginSchema,
  insertUserSchema,
  insertAdminNoteSchema,
  insertContactSchema,
  insertTestimonialSchema,
  ageConfirmedSchema,
  type AdminNote,
  type RentalApplication,
  type Rental,
  type User,
} from "@shared/schema";
import { RENEWAL_TERMS_VERSION, CANCELLATION_NOTICE_DAYS, renewalSummary, checkoutTrial } from "@shared/renewal";
import { requireAuth, requireAdmin, requireRenter, requireSignedIn, requireRenterAnyEmail, sessionUser, endUserSessions, canSeeCompany } from "./auth";
import { verifyUnsubscribeToken, renderUnsubscribePage } from "./unsubscribe";
import {
  attachSubscriptionToRental,
  consentAtFromMetadata,
  findLiveSubscriptionForRental,
  expireOpenCheckoutSessions,
  isLiveSubscription,
  markSubscriptionEnded,
  cancelSubscriptionNow,
  createMonthlySubscription,
  noticeSchedule,
  scheduledEnd,
} from "./subscription-service";
import {
  FileRejectedError, deleteFromCloudinary, documentFormat, isCloudinaryConfigured, isPng,
  uploadPrivateDocument, uploadPrivateHtml, uploadPrivateImage, uploadToCloudinary,
} from "./cloudinary";
import {
  fileLink, presentDocument, presentPhoto, presentRental, presentRentalToRenter, presentTrailer, registerPrivateFileRoutes,
} from "./private-files";
import {
  sendAdminApplicationAlert,
  sendRenterAcknowledgment,
  sendRejectionEmail,
  sendCOIRequest,
  sendMoreInfoRequest,
  sendInviteEmail,
  sendApplicationApprovedEmail,
  sendVerificationEmail,
  sendAgreementSignedEmails,
  sendContactFormEmail,
  sendPasswordResetEmail,
  sendSubscriptionCancelRequestedEmails,
  sendDocumentsSubmittedAdminEmail,
  sendDocumentsReceivedRenterEmail,
  trailerFields,
} from "./email-service";
import { lookupByDot, lookupByMc } from "./safer";
import { logAuditEvent } from "./audit-service";
import { emailed, newInvite, renewInvite, sendInvite } from "./accounts";
import { AGREEMENT_TERMS_VERSION, agreementClauses } from "@shared/agreement";
import { COMPANY, YARD } from "@shared/constants";
import { CERTIFICATES, DOC_MAX_BYTES, docLabel, docList, hasMcNumber, missingDocs, renterMayDelete, type Certificate } from "@shared/documents";
import { ADMIN_DOMAINS_TEXT, isAllowedAdminEmail } from "@shared/admin-email";
import { isReplaceableSignUp, mayReplaceSignUpNow, neverRegistered } from "@shared/account-rules";
import { isEditableContentKey } from "@shared/site-content";
import {
  SERVICE_PLAN, formatCents, monthlyTotalCents, servicePlanCents,
  agreementPaymentRows, firstPaymentBreakdown, firstPaymentCents, servicePlanSummary, RESERVE_CLAUSE, RESERVE_FEE_CENTS, RESERVE_HOLD_HOURS,
} from "@shared/pricing";
import { engineHoursIncluded, formatTypeLabel, formatUnitLabel, hasEngineHours } from "@shared/trailer-format";
import { monthlyPriceItems } from "./billing";
import { finalizeDepositPayment } from "./deposit-service";
import { closeIntent, closeOpenFirstPayments, findIntent, isFirstPaymentFor, isReserveFeeFor, openFirstPayment, openReserveFee, paymentFromIntent, paymentProblem } from "./first-payment";
import { accountState, registerAdminRentalRoutes } from "./admin-rental-routes";
import { RefusedError, confirmReturn, lapseIfDue, pickupChange, recordNotice, recordSignature, reportReturn, requestCancellation, startBillingAtPickup } from "./rental-service";
import { clearIfSettled } from "./payment-overdue";
import { closeReservePage, recordReserveFee } from "./reservation";
import { signedAgreementHtml } from "./agreement-document";
import { beforePickup, canBeSigned, canReserve, holdHasLapsed, isListable, isLive, monthlyRevenueCents, needsNewSignature, owesFirstPayment, renterMayOpen, returnScan, termsToSign } from "@shared/rental-rules";
import bcrypt from "bcrypt";
import { randomBytes } from "crypto";
import { z } from "zod";
import { getPublicTrailers, getPublicTrailer, invalidatePublicTrailers } from "./public-trailers";
import { buildSitemap, buildLlmsTxt, INDEXNOW_KEY } from "./seo";

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
// Documents (COI, authority, license) may be PDFs up to 20MB. Photos keep the 10MB `upload` limiter above.
const uploadDoc = multer({ storage: multer.memoryStorage(), limits: { fileSize: DOC_MAX_BYTES, files: CERTIFICATES.length } });

function getBaseUrl(req: Request): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  return `${req.protocol}://${req.get("host")}`;
}

/** The Stripe customer that pays for this rental, made on its first card payment. */
async function stripeCustomerOf(stripe: Stripe, rental: Rental, user: User): Promise<string> {
  if (rental.stripeCustomerId) return rental.stripeCustomerId;
  const company = await storage.getCompany(rental.companyId);
  const customer = await stripe.customers.create({
    email: user.username,
    name: company?.name ?? `${user.firstName} ${user.lastName}`,
    metadata: { rentalId: rental.id, companyId: rental.companyId, userId: user.id },
  }, { idempotencyKey: `customer_rental_${rental.id}_${user.id}` });
  await storage.updateRental(rental.id, { stripeCustomerId: customer.id });
  return customer.id;
}

/** The notes a renter may see, without the fields that are only for admins. */
function sharedNotes(notes: AdminNote[]) {
  return notes
    .filter((n) => n.isShared)
    .map(({ id, body, authorId, isPinned, createdAt }) => ({ id, body, authorId, isPinned, createdAt }));
}

/**
 * "Submitted" and "reviewed" stand for a complete set. When a needed file is
 * gone, or one more is needed, the renter has to upload it and submit again.
 * Returns what is missing if that changed the status.
 */
async function reopenIncompleteDocuments(companyId: string): Promise<Certificate[]> {
  const company = await storage.getCompany(companyId);
  if (!company || company.docsStatus === "not_submitted") return [];
  const missing = missingDocs((await storage.getDocuments(companyId)).filter((d) => !d.isAdminOnly).map((d) => d.type), company);
  if (missing.length) await storage.updateCompany(companyId, { docsStatus: "not_submitted", docsSubmittedAt: null });
  return missing;
}

/** After a trailer swap the earlier photos show the other unit. */
async function checkinPhotosOfCurrentTrailer(rental: Rental) {
  const photos = await storage.getCheckinPhotos(rental.id);
  return rental.trailerSwappedAt ? photos.filter((p) => p.createdAt > rental.trailerSwappedAt!) : photos;
}

export async function registerRoutes(app: Express): Promise<Server> {
  // Any admin write, pickup or return can change what the public sees. Drop
  // the public inventory cache once the response is done so the site, the
  // sitemap and llms.txt reflect it immediately.
  app.use(["/api/admin", "/api/pickup", "/api/return"], (req: Request, res: Response, next) => {
    if (req.method !== "GET") res.on("finish", invalidatePublicTrailers);
    next();
  });

  registerPrivateFileRoutes(app);
  registerAdminRentalRoutes(app);

  // ── Auth ────────────────────────────────────────────────────────────
  app.post("/api/auth/login", async (req: Request, res: Response) => {
    try {
      const { username, password } = loginSchema.parse(req.body);
      const user = await storage.getUserByEmail(username);
      if (!user || !user.isActive) return res.status(401).json({ message: "Invalid credentials" });
      const valid = await bcrypt.compare(password, user.password);
      if (!valid) return res.status(401).json({ message: "Invalid credentials" });
      const payload = { id: user.id, email: user.username, firstName: user.firstName, lastName: user.lastName, role: user.role };
      req.session.regenerate((err) => {
        if (err) { console.error("[session] regenerate error:", err); return res.status(500).json({ message: "Session error" }); }
        req.session.userId = user.id;
        req.session.userRole = user.role;
        req.session.save((err) => {
          if (err) { console.error("[session] save error:", err); return res.status(500).json({ message: "Session error" }); }
          return res.json(payload);
        });
      });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/auth/logout", (req: Request, res: Response) => {
    req.session.destroy(() => res.json({ success: true }));
  });

  app.get("/api/auth/me", async (req: Request, res: Response) => {
    try {
      const user = await sessionUser(req, res);
      if (!user) return res.status(401).json({ message: "Not authenticated" });
      return res.json({ id: user.id, email: user.username, firstName: user.firstName, lastName: user.lastName, role: user.role, companyId: user.companyId });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/my/company", requireAuth, async (req: Request, res: Response) => {
    const user = await storage.getUser(req.session!.userId!);
    if (!user?.companyId) return res.status(404).json({ message: "No company on file" });
    const company = await storage.getCompany(user.companyId);
    if (!company) return res.status(404).json({ message: "Company not found" });
    return res.json(company);
  });

  // ── Signup ──────────────────────────────────────────────────────────
  const signupSchema = insertUserSchema.pick({ username: true, password: true, firstName: true, lastName: true }).extend({
    username: z.string().email("Valid email required"),
    password: z.string().min(8, "Password must be at least 8 characters"),
    firstName: z.string().min(1, "First name is required"),
    lastName: z.string().min(1, "Last name is required"),
    ageConfirmed: ageConfirmedSchema,
  });

  // Anyone can sign up with somebody else's address, so what reaches one mailbox
  // is limited as well as what one visitor can ask for. Refused sends do not count.
  const MAILS_PER_DAY = 5;
  async function mayEmail(recipient: string, template: string, minutesApart: number, hours = 24): Promise<boolean> {
    const sent = await storage.emailsSentSince(recipient, template, new Date(Date.now() - hours * 60 * 60 * 1000));
    return sent.length < MAILS_PER_DAY && !sent.some((at) => at.getTime() > Date.now() - minutesApart * 60 * 1000);
  }

  // A new link replaces the last one. Returns false, and the last one stays, when it is too soon for another.
  async function emailVerificationLink(user: User): Promise<boolean> {
    if (!(await mayEmail(user.username, "email_verification", 2))) return false;
    const token = randomBytes(32).toString("hex");
    await storage.updateUser(user.id, {
      emailVerificationToken: token,
      emailVerificationExpiry: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    await sendVerificationEmail({ email: user.username, firstName: user.firstName, token });
    return true;
  }

  // Approved, but the invite was never used. A sign-up must not open that
  // account, so the mailbox gets the link again. The visitor is told nothing of
  // this. A link that still works stays the same, and stays as long as it was.
  async function resendInviteAfterSignUp(req: Request, user: User): Promise<void> {
    if (!(await mayEmail(user.username, "invite_email", 10))) return;
    let inviteToken = user.inviteToken!;
    let expiresAt = user.inviteExpiry ?? undefined;
    if (user.inviteExpiry && user.inviteExpiry < new Date()) {
      inviteToken = randomBytes(32).toString("hex");
      expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
      await storage.updateUser(user.id, { inviteToken, inviteExpiry: expiresAt });
    }
    const { emailSent } = await sendInvite({ ...user, inviteToken, inviteExpiry: expiresAt ?? null });
    if (!emailSent) return;
    await logAuditEvent({
      req,
      actionType: "invite_resent",
      entityType: "user",
      entityId: user.id,
      description: `Account invite sent again to ${user.username} after a sign-up attempt with that email${inviteToken === user.inviteToken ? "" : "; the earlier link had expired"}`,
      isAdminEntry: false,
    });
  }

  app.post("/api/auth/signup", async (req: Request, res: Response) => {
    try {
      const { password, firstName, lastName, ...body } = signupSchema.parse(req.body);
      const username = body.username.toLowerCase();
      const existing = await storage.getUserByEmail(username);
      if (existing && !existing.isActive && existing.inviteToken && existing.role === "renter") {
        resendInviteAfterSignUp(req, existing).catch((e: unknown) => console.error("[signup] invite email failed:", e));
      }
      const EXISTS = "An account with this email already exists. Sign in, or reset your password.";
      if (existing && !isReplaceableSignUp(existing, await storage.getAccountActivity(existing))) return res.status(409).json({ message: EXISTS });
      if (existing) {
        const replaced = (await storage.getAuditLogs("user", existing.id)).filter((l) => l.actionType === "signup_replaced").map((l) => l.createdAt);
        if (!mayReplaceSignUpNow(existing, replaced, new Date()) || !(await mayEmail(existing.username, "email_verification", 2))) {
          return res.status(429).json({ message: `Somebody signed up with ${existing.username} a short while ago. If it was you, use the link we sent to confirm it, or reset your password: that confirms the address too. Otherwise try again later.` });
        }
      }
      const hashed = await bcrypt.hash(password, 10);
      // ageConfirmed validated as literal true above; record when they attested
      const details = { password: hashed, firstName, lastName, ageConfirmedAt: new Date() };
      // An address nobody confirmed belongs to nobody yet, so a mistyped or
      // borrowed one does not stay taken. The earlier password, confirmation link
      // and sessions stop working; only the mailbox decides whose account it is.
      // So a password reset that was asked for goes on: only the mailbox has it.
      const user = existing
        ? await storage.replaceUnconfirmedSignUp(existing.id, {
            ...details, createdAt: new Date(), emailVerificationToken: null, emailVerificationExpiry: null,
          })
        : await storage.createUser({ ...details, username, role: "renter", isActive: true });
      if (!user) return res.status(409).json({ message: EXISTS });
      if (existing) {
        await endUserSessions(user.id);
        await logAuditEvent({
          req,
          actionType: "signup_replaced",
          entityType: "user",
          entityId: user.id,
          description: `New sign-up with ${user.username} replaced an earlier one that was never confirmed`,
        });
      }
      emailVerificationLink(user).catch((e: unknown) => console.error("[signup] verification email failed:", e));
      req.session.regenerate((err) => {
        if (err) { console.error("[session] regenerate error:", err); return res.status(500).json({ message: "Session error" }); }
        req.session.userId = user.id;
        req.session.userRole = user.role;
        req.session.save((err) => {
          if (err) { console.error("[session] save error:", err); return res.status(500).json({ message: "Session error" }); }
          return res.status(201).json({ id: user.id, email: user.username, firstName: user.firstName, lastName: user.lastName, role: user.role });
        });
      });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // The person must be signed in to the account they are confirming. Otherwise
  // someone could sign up with an applicant's email and have the applicant,
  // by clicking the link in good faith, confirm that account for them.
  app.post("/api/auth/verify-email", requireSignedIn, async (req: Request, res: Response) => {
    try {
      const { token } = z.object({ token: z.string().min(1).max(200) }).parse(req.body);
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Not authenticated" });
      if (user.emailVerifiedAt) return res.json({ success: true });
      if (user.emailVerificationToken !== token) {
        return res.status(400).json({ message: `This link does not confirm ${user.username}, the account you are signed in to. If you asked for more than one link, use the newest.` });
      }
      if (!user.emailVerificationExpiry || user.emailVerificationExpiry < new Date()) {
        return res.status(410).json({ message: "This link has expired. Get a new one from your dashboard." });
      }
      await storage.updateUser(user.id, { emailVerifiedAt: new Date(), emailVerificationToken: null, emailVerificationExpiry: null });
      await logAuditEvent({
        req,
        userId: user.id,
        actionType: "email_verified",
        entityType: "user",
        entityId: user.id,
        description: `Email address confirmed for ${user.username}`,
      });
      return res.json({ success: true });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid link" });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/auth/resend-verification", requireSignedIn, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Not authenticated" });
      if (!user.emailVerifiedAt && !(await emailVerificationLink(user))) {
        return res.status(429).json({ message: `We already sent a link to ${user.username}. Check your inbox and spam folder for the newest one. You can ask for another in a few minutes, up to ${MAILS_PER_DAY} a day.` });
      }
      return res.json({ success: true });
    } catch (err: unknown) {
      console.error("[resend-verification]", err);
      return res.status(502).json({ message: `The email could not be sent. Please try again, or write to ${COMPANY.email}.` });
    }
  });

  // ── Marketing unsubscribe (public, server-rendered, no client route) ──
  // Token is signed with SESSION_SECRET (see server/unsubscribe.ts). GET only
  // renders a confirmation page with a single POST button, because link
  // scanners and mail-client prefetchers follow GETs. POST performs the
  // opt-out: it always upserts the lowercased address into
  // marketing_suppressions and, when a user row matches (case-insensitively),
  // also sets users.marketing_opt_out_at. RFC 8058 one-click unsubscribe (the
  // List-Unsubscribe-Post header set by sendMarketing) has mail clients POST
  // to this same URL. The page reads the same whether or not an account
  // exists for the email, so the endpoint cannot be used to probe for accounts.
  app.get("/unsubscribe/:token", (req: Request, res: Response) => {
    const email = verifyUnsubscribeToken(req.params.token ?? "");
    if (!email) {
      return res.status(400).type("html").send(renderUnsubscribePage({ state: "invalid" }));
    }
    return res.type("html").send(renderUnsubscribePage({ state: "confirm", email, action: req.originalUrl }));
  });
  app.post("/unsubscribe/:token", async (req: Request, res: Response) => {
    try {
      const email = verifyUnsubscribeToken(req.params.token ?? "");
      if (!email) {
        return res.status(400).type("html").send(renderUnsubscribePage({ state: "invalid" }));
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const oneClick = body["List-Unsubscribe"] === "One-Click";
      const inserted = await storage.addMarketingSuppression(email, oneClick ? "one_click_post" : "unsubscribe_page");

      const user = await storage.getUserByEmail(email);
      let userUpdated = false;
      if (user && !user.marketingOptOutAt) {
        await storage.updateUser(user.id, { marketingOptOutAt: new Date() });
        userUpdated = true;
      }
      // A token never expires (the link in an old email must keep working), so
      // a replay is a no-op: only the first opt-out writes an audit row.
      if (inserted || userUpdated) {
        await logAuditEvent({
          req,
          userId: user?.id ?? null,
          actionType: "marketing_opt_out",
          entityType: user ? "user" : "email",
          entityId: user?.id ?? email,
          description: `Marketing opt-out recorded for ${email} via ${oneClick ? "one-click unsubscribe" : "unsubscribe page"}`,
          isAdminEntry: false,
        });
      }
      return res.type("html").send(renderUnsubscribePage({ state: "done", email }));
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).type("html").send(renderUnsubscribePage({ state: "invalid" }));
    }
  });

  // ── File upload (Cloudinary) ─────────────────────────────────────────
  app.post("/api/admin/upload", requireAdmin, upload.single("file"), async (req: Request, res: Response) => {
    try {
      if (!req.file) return res.status(400).json({ message: "No file provided" });
      if (!isCloudinaryConfigured()) {
        return res.status(503).json({
          message: "Image storage is not configured. Please set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in environment variables."
        });
      }
      const url = await uploadToCloudinary(req.file.buffer);
      return res.json({ url });
    } catch (err: unknown) {
      if (err instanceof FileRejectedError) return res.status(400).json({ message: err.message });
      console.error(err);
      return res.status(500).json({ message: "Upload failed" });
    }
  });

  // ── Trailers (public) ───────────────────────────────────────────────
  // Only available units that no open rental holds, without the full VIN or the registration document.
  // Rented and in-service units are hidden until an admin publishes them
  // again from the inventory page. See server/public-trailers.ts.
  app.get("/api/trailers", async (_req: Request, res: Response) => {
    try {
      res.set("Cache-Control", "public, max-age=60");
      return res.json(await getPublicTrailers());
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/trailers/:id", async (req: Request, res: Response) => {
    try {
      const trailer = await getPublicTrailer(req.params.id);
      if (!trailer) return res.status(404).json({ message: "This unit is not listed right now" });
      return res.json(trailer);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Crawler and agent entry points (built from the same public inventory) ──
  app.get("/sitemap.xml", async (_req: Request, res: Response) => {
    try {
      const xml = buildSitemap(await getPublicTrailers());
      return res.set({ "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=300" }).send(xml);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).type("text/plain").send("sitemap unavailable");
    }
  });

  // IndexNow key file: proves to Bing and Yandex that crawl pings for this host come from us.
  app.get(`/${INDEXNOW_KEY}.txt`, (_req: Request, res: Response) => {
    res.set({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400" }).send(INDEXNOW_KEY);
  });

  app.get("/llms.txt", async (_req: Request, res: Response) => {
    try {
      const txt = buildLlmsTxt(await getPublicTrailers());
      return res.set({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=300" }).send(txt);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).type("text/plain").send("llms.txt unavailable");
    }
  });

  // ── Trailers (admin) ────────────────────────────────────────────────
  app.get("/api/admin/trailers", requireAdmin, async (req: Request, res: Response) => {
    try {
      const [trailerList, held] = await Promise.all([storage.getTrailers(undefined, false), storage.getOpenRentalsByTrailer()]);
      return res.json(await Promise.all(trailerList.map(async (t) => {
        const rental = held.get(t.id);
        const company = rental && await storage.getCompany(rental.companyId);
        // The open rental that keeps the unit off the site, whatever its own status says.
        return { ...presentTrailer(t), heldBy: rental ? { id: rental.id, status: rental.status, companyName: company?.name ?? "Unknown company" } : null };
      })));
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // Responses carry our own link in place of what is stored, so a client that
  // sends back what it was given must not overwrite the stored value with it.
  const trailerWriteSchema = insertTrailerSchema.extend({
    registrationUrl: z.string().url().nullable().optional().or(z.string().startsWith("/api/files/").transform(() => undefined)),
  });

  app.post("/api/admin/trailers", requireAdmin, async (req: Request, res: Response) => {
    try {
      const data = trailerWriteSchema.parse(req.body);
      const trailer = await storage.createTrailer(data);
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "create_trailer",
        entityType: "trailer",
        entityId: trailer.id,
        description: `Created trailer: ${formatUnitLabel(trailer)} (VIN ${trailer.vin})`,
        isAdminEntry: true,
      });
      return res.json(presentTrailer(trailer));
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // Pending rentals hold their trailer by themselves; an active one must not be listed again by hand.
  const RENTED_OUT = "This trailer is on an active rental, so it cannot be set to available. Confirm its return or cancel the rental first.";
  const isRentedOut = async (id: string) => {
    const rental = await storage.getOpenRentalForTrailer(id);
    return !!rental && isLive(rental);
  };

  app.patch("/api/admin/trailers/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const allowed = trailerWriteSchema.partial().parse(req.body);
      const before = await storage.getTrailer(req.params.id);
      if (!before) return res.status(404).json({ message: "Trailer not found" });
      if (allowed.status === "available" && before.status !== "available" && await isRentedOut(before.id)) return res.status(409).json({ message: RENTED_OUT });
      const trailer = await storage.updateTrailer(req.params.id, allowed);
      if (!trailer) return res.status(404).json({ message: "Trailer not found" });
      const changedFields = Object.keys(allowed) as (keyof typeof allowed)[];
      const beforeSnapshot: Record<string, unknown> = {};
      const afterSnapshot: Record<string, unknown> = {};
      for (const k of changedFields) {
        beforeSnapshot[k] = (before as Record<string, unknown>)[k];
        afterSnapshot[k] = (allowed as Record<string, unknown>)[k];
      }
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "update_trailer",
        entityType: "trailer",
        entityId: trailer.id,
        description: `Updated trailer: ${trailer.vin}`,
        metadata: { before: beforeSnapshot, after: afterSnapshot, fields: changedFields },
        isAdminEntry: true,
      });
      return res.json(presentTrailer(trailer));
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.delete("/api/admin/trailers/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const trailer = await storage.updateTrailer(req.params.id, { status: "inactive" });
      if (!trailer) return res.status(404).json({ message: "Trailer not found" });
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "retire_trailer",
        entityType: "trailer",
        entityId: trailer.id,
        description: `Retired trailer: ${trailer.vin}`,
        isAdminEntry: true,
      });
      return res.json({ success: true });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/admin/trailers/:id/restore", requireAdmin, async (req: Request, res: Response) => {
    try {
      if (await isRentedOut(req.params.id)) return res.status(409).json({ message: RENTED_OUT });
      const trailer = await storage.updateTrailer(req.params.id, { status: "available" });
      if (!trailer) return res.status(404).json({ message: "Trailer not found" });
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "restore_trailer",
        entityType: "trailer",
        entityId: trailer.id,
        description: `Restored trailer: ${trailer.vin}`,
        isAdminEntry: true,
      });
      return res.json(presentTrailer(trailer));
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Trailer Photos ───────────────────────────────────────────────────
  app.post("/api/admin/trailers/:id/photos", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { url, isPrimary, displayOrder } = insertTrailerPhotoSchema.omit({ trailerId: true }).parse(req.body);
      const photo = await storage.addTrailerPhoto({ trailerId: req.params.id, url, isPrimary: isPrimary ?? false, displayOrder: displayOrder ?? 0 });
      return res.json(photo);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.patch("/api/admin/photos/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const updateSchema = z.object({ isPrimary: z.boolean().optional(), displayOrder: z.number().int().optional() });
      const data = updateSchema.parse(req.body);
      const photo = await storage.updateTrailerPhoto(req.params.id, data);
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      return res.json(photo);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.delete("/api/admin/photos/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const photo = await storage.getTrailerPhoto(req.params.id);
      if (photo?.url) {
        await deleteFromCloudinary(photo.url);
      }
      await storage.deleteTrailerPhoto(req.params.id);
      return res.json({ success: true });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── QR Code (trailer-level — resolves active rental's pickup token) ─────
  app.get("/api/admin/trailers/:id/qr", requireAdmin, async (req: Request, res: Response) => {
    try {
      const trailer = await storage.getTrailer(req.params.id);
      if (!trailer) return res.status(404).json({ message: "Trailer not found" });

      const rentals = await storage.listRentals();
      const activeRental = rentals.find(
        (r: { trailerId: string; pickupToken: string | null; status: string }) =>
          r.trailerId === trailer.id && r.pickupToken && ["active", "active_in_use"].includes(r.status)
      );
      if (!activeRental?.pickupToken) {
        return res.status(404).json({ message: "No active rental with a pickup token found for this trailer" });
      }

      const domainUrl = process.env.APP_URL || "https://trailers.rentals";
      const pickupUrl = `${domainUrl}/pickup/${activeRental.pickupToken}`;

      const qrBuffer = await QRCode.toBuffer(pickupUrl, {
        type: "png",
        width: 400,
        margin: 2,
        color: { dark: "#000000", light: "#ffffff" },
      });

      res.setHeader("Content-Type", "image/png");
      res.setHeader("Content-Disposition", `attachment; filename="trailer-${trailer.vin}-pickup-qr.png"`);
      return res.send(qrBuffer);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── QR Code download for rental (pickup or return) ────────────────────
  app.get("/api/admin/rentals/:id/qr/:type", requireAdmin, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });

      const qrType = req.params.type;
      if (qrType !== "pickup" && qrType !== "return") {
        return res.status(400).json({ message: "Invalid QR type. Must be 'pickup' or 'return'" });
      }
      const token = qrType === "return" ? rental.returnToken : rental.pickupToken;
      if (!token) return res.status(404).json({ message: `No ${qrType} token generated for this rental` });

      const domainUrl = process.env.APP_URL || "https://trailers.rentals";
      const path = qrType === "return" ? "return" : "pickup";
      const url = `${domainUrl}/${path}/${token}`;

      const qrBuffer = await QRCode.toBuffer(url, {
        type: "png",
        width: 400,
        margin: 2,
        color: { dark: "#000000", light: "#ffffff" },
      });

      res.setHeader("Content-Type", "image/png");
      res.setHeader("Content-Disposition", `attachment; filename="rental-${rental.id.slice(-8)}-${qrType}-qr.png"`);
      return res.send(qrBuffer);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin Notes ──────────────────────────────────────────────────────
  app.get("/api/admin/notes/:entityType/:entityId", requireAdmin, async (req: Request, res: Response) => {
    try {
      const notes = await storage.getAdminNotes(req.params.entityType, req.params.entityId);
      return res.json(notes);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/admin/notes", requireAdmin, async (req: Request, res: Response) => {
    try {
      const data = insertAdminNoteSchema.parse({ ...req.body, authorId: req.session.userId });
      const note = await storage.createAdminNote(data);

      if (data.entityType === "rental_application" || data.entityType === "rental") {
        await logAuditEvent({
          req,
          userId: req.session.userId!,
          actionType: "note_added",
          entityType: data.entityType,
          entityId: data.entityId,
          description: note.isShared ? "Admin added a note shared with the renter" : "Admin added an internal note",
          isAdminEntry: true,
        });
      }

      return res.json(note);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.delete("/api/admin/notes/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const note = await storage.deleteAdminNote(req.params.id);
      if (!note) return res.status(404).json({ message: "Note not found" });
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "note_deleted",
        entityType: note.entityType,
        entityId: note.entityId,
        description: `Admin deleted ${note.isShared ? "a note shared with the renter" : "an internal note"}`,
        metadata: { body: note.body, authorId: note.authorId, createdAt: note.createdAt },
        isAdminEntry: true,
      });
      return res.json({ success: true });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Renter/Admin Message Thread (admin notes scoped to rental) ───────
  // Renters can view messages on their own rentals; admin can post from admin UI

  app.get("/api/rentals/:id/messages", requireAuth, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      // Admins can see any rental; renters can only see their own
      if (user.role !== "admin" && user.companyId !== rental.companyId) {
        return res.status(403).json({ message: "Access denied" });
      }
      const notes = await storage.getAdminNotes("rental", req.params.id);
      return res.json(user.role === "admin" ? notes : sharedNotes(notes));
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/rentals/:id/messages", requireAuth, async (req: Request, res: Response) => {
    try {
      const bodySchema = z.object({ body: z.string().min(1, "Message cannot be empty").max(1000) });
      const { body } = bodySchema.parse(req.body);
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      // Renters can only post on their own rentals
      if (user.role !== "admin" && user.companyId !== rental.companyId) {
        return res.status(403).json({ message: "Access denied" });
      }
      const note = await storage.createAdminNote({
        authorId: user.id,
        entityType: "rental",
        entityId: req.params.id,
        body,
        isPinned: false,
        isShared: true,
      });
      await logAuditEvent({
        req,
        userId: user.id,
        actionType: "rental_message_sent",
        entityType: "rental",
        entityId: req.params.id,
        description: `${user.role === "admin" ? "Admin" : "Renter"} sent message on rental ${req.params.id}`,
        isAdminEntry: user.role === "admin",
      });
      return res.status(201).json(note);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // Also expose note authors (so we can show names in thread) via admin notes author lookup
  app.get("/api/admin/notes/author/:userId", requireAdmin, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUser(req.params.userId);
      if (!user) return res.status(404).json({ message: "User not found" });
      return res.json({ id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Rental Applications — public submission ──────────────────────────
  // JSON, or multipart when certificates are attached: the same JSON in the
  // field `payload`, plus one file per certificate.
  app.post("/api/applications", uploadDoc.fields(CERTIFICATES.map((name) => ({ name, maxCount: 1 }))), async (req: Request, res: Response) => {
    try {
      let body: unknown = req.body;
      if (req.is("multipart/form-data")) {
        try {
          body = JSON.parse(String(req.body.payload));
        } catch {
          return res.status(400).json({ message: "Invalid input" });
        }
      }
      // ageConfirmed is validated (must be true) and stored as a timestamp, not as the flag itself
      const { ageConfirmed: _ageConfirmed, ...data } = insertRentalApplicationSchema.parse(body);
      // Only listed (available) units accept applications, so a renter or an
      // agent arriving from a stale link gets a clear answer, not a dead file.
      const trailer = await storage.getTrailer(data.trailerId);
      if (!trailer || !isListable(trailer, await storage.getOpenRentalForTrailer(trailer.id))) {
        return res.status(400).json({ message: "This unit is no longer available. Please choose another trailer." });
      }

      // A file the applicant can replace is refused before anything is saved.
      const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
      const attached = CERTIFICATES.flatMap((type) => (files[type] ?? []).map((file) => ({ type, file })));
      for (const { type, file } of attached) {
        try {
          documentFormat(file.buffer);
        } catch (err) {
          if (err instanceof FileRejectedError) return res.status(400).json({ message: `${docLabel(type)}: ${err.message}` });
          throw err;
        }
      }

      const renterToken = randomBytes(32).toString("hex");
      const application = await storage.createRentalApplication({ ...data, renterToken, status: "pending", ageConfirmedAt: new Date() });

      // From here the application stands. A file that cannot be stored is
      // reported, not fatal: sending the form again would make a second application.
      const saved: Certificate[] = [];
      const failed: Certificate[] = [];
      for (const { type, file } of attached) {
        let url: string | undefined;
        try {
          url = await uploadPrivateDocument(file.buffer, `documents/${type}`);
          await storage.createDocument({
            applicationId: application.id, companyId: null, type, url, fileName: file.originalname, isAdminOnly: false, uploadedBy: null,
          });
          saved.push(type);
        } catch (err) {
          console.error(`[applications] could not store ${type} of ${application.id}:`, err);
          if (url) await deleteFromCloudinary(url);
          failed.push(type);
        }
      }

      const account = await storage.getUserByEmail(application.email).catch(() => undefined);
      const appData = {
        ...application,
        ...trailerFields(trailer),
        priceMonthly: trailer.priceMonthly,
        documents: saved,
        documentsFailed: failed,
        hasAccount: !!account?.isActive,
      };

      // Non-fatal: a failed send shows in the email log
      await Promise.allSettled([
        sendAdminApplicationAlert(appData),
        sendRenterAcknowledgment(appData),
      ]);

      await logAuditEvent({
        req,
        actionType: "application_submitted",
        entityType: "rental_application",
        entityId: application.id,
        description: `New rental application from ${application.companyName} (DOT: ${application.dotNumber})`
          + (saved.length ? `. Attached: ${docList(saved)}` : "")
          + (failed.length ? `. Could not be saved: ${docList(failed)}` : ""),
        isAdminEntry: false,
      });

      return res.json({ success: true, id: application.id, documentsSaved: saved, documentsFailed: failed });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Public: renter response info (keyed by renterToken, not bare ID) ──
  app.get("/api/applications/respond/:renterToken/info", async (req: Request, res: Response) => {
    try {
      const application = await storage.getRentalApplicationByRenterToken(req.params.renterToken);
      if (!application) return res.status(404).json({ message: "Application not found" });
      return res.json({
        id: application.id,
        companyName: application.companyName,
        ownerName: application.ownerName,
        status: application.status,
      });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Public: get questions for renter response page (keyed by renterToken) ──
  app.get("/api/applications/respond/:renterToken/questions", async (req: Request, res: Response) => {
    try {
      const application = await storage.getRentalApplicationByRenterToken(req.params.renterToken);
      if (!application || application.status !== "needs_info") {
        return res.json([]);
      }
      const notes = await storage.getAdminNotes("rental_application", application.id);
      const questions = notes
        .filter((n) => n.isShared && n.body.startsWith("[More Info Request]"))
        .map((n) => ({ body: n.body, createdAt: n.createdAt }));
      return res.json(questions);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Public: renter submits response (keyed by renterToken) ──────────
  const renterResponseSchema = z.object({ response: z.string().min(1, "Response required") });

  app.post("/api/applications/respond/:renterToken", async (req: Request, res: Response) => {
    try {
      const { response } = renterResponseSchema.parse(req.body);
      const application = await storage.getRentalApplicationByRenterToken(req.params.renterToken);
      if (!application) return res.status(404).json({ message: "Application not found" });
      if (application.status !== "needs_info") {
        return res.status(400).json({ message: "No additional information is currently required for this application." });
      }

      await storage.createAdminNote({
        authorId: "renter", // explicit external-responder marker (no portal user on renter side)
        entityType: "rental_application",
        entityId: application.id,
        body: `[Renter Reply] ${response}`,
        isPinned: false,
        isShared: true,
      });

      await logAuditEvent({
        req,
        actionType: "renter_replied",
        entityType: "rental_application",
        entityId: application.id,
        description: `Renter (${application.companyName}) submitted a response to more-info request`,
        isAdminEntry: false,
      });

      return res.json({ success: true });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin: list applications ─────────────────────────────────────────
  app.get("/api/admin/applications", requireAdmin, async (req: Request, res: Response) => {
    try {
      const status = req.query.status as string | undefined;
      // Without ?archived=only, archived applications are left out
      const archivedOnly = req.query.archived === "only";
      const applications = (await storage.listRentalApplications(status)).filter((a) => !!a.archivedAt === archivedOnly);
      const enriched = await Promise.all(
        applications.map(async (app) => {
          const trailer = await storage.getTrailer(app.trailerId).catch(() => undefined);
          return {
            ...app,
            trailerType: trailer?.type ?? null,
            trailerName: trailer ? formatUnitLabel(trailer) : null,
            trailerVin: trailer?.vin ?? null,
          };
        })
      );
      return res.json(enriched);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin: get single application (auto-runs SAFER lookup) ──────────
  app.get("/api/admin/applications/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const application = await storage.getRentalApplication(req.params.id);
      if (!application) return res.status(404).json({ message: "Application not found" });

      const [trailer, documents] = await Promise.all([
        storage.getTrailer(application.trailerId).catch(() => undefined),
        storage.getApplicationDocuments(application.id),
      ]);
      const trailerInfo = {
        // Only until approval; from then on they are the company's documents
        documents: documents.map(presentDocument),
        trailerType: trailer?.type ?? null,
        trailerName: trailer ? formatUnitLabel(trailer) : null,
        trailerVin: trailer?.vin ?? null,
        trailerPriceMonthly: trailer?.priceMonthly ?? null,
        trailerLocation: trailer?.location ?? null,
        trailerPrimaryPhoto: trailer?.photos?.find(p => p.isPrimary)?.url ?? trailer?.photos?.[0]?.url ?? null,
      };

      // Auto-run SAFER if not cached (DOT first, MC fallback)
      if (!application.saferData && application.dotNumber) {
        try {
          let safer = await lookupByDot(application.dotNumber);
          if (!safer.success && application.mcNumber) {
            const mcResult = await lookupByMc(application.mcNumber);
            if (mcResult.success) safer = mcResult;
          }
          const saferJson = JSON.stringify(safer);
          await storage.updateRentalApplication(application.id, { saferData: saferJson });
          return res.json({ ...application, ...trailerInfo, saferData: saferJson });
        } catch { /* non-fatal: return without SAFER */ }
      }

      return res.json({ ...application, ...trailerInfo });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // An application changes only through the actions below: approving makes the
  // company and the invite, and rejecting writes the reason the renter sees.

  // ── Admin: approve ───────────────────────────────────────────────────
  app.post("/api/admin/applications/:id/approve", requireAdmin, async (req: Request, res: Response) => {
    try {
      const application = await storage.getRentalApplication(req.params.id);
      if (!application) return res.status(404).json({ message: "Application not found" });

      const email = application.email.trim().toLowerCase();
      let renterUser = await storage.getUserByEmail(email);
      if (renterUser?.role === "admin") {
        return res.status(409).json({ message: `${email} is an admin account. Ask the applicant to apply with a different email.` });
      }
      if (renterUser && !renterUser.isActive && !renterUser.inviteToken) {
        return res.status(409).json({ message: `The ${neverRegistered(renterUser) ? `invite for ${email} was cancelled. Use Invite again` : `account for ${email} was deactivated. Reactivate it`} under Users before you approve this application.` });
      }

      // An account belongs to one company, so a second application joins the
      // first one's company; a new company would cut the renter off from their
      // current rental, documents and billing.
      let company = renterUser?.companyId ? await storage.getCompany(renterUser.companyId) : undefined;
      if (company) {
        const dot = (n: string | null) => (n ?? "").replace(/\D/g, "").replace(/^0+/, "");
        if (dot(company.dotNumber) && dot(company.dotNumber) !== dot(application.dotNumber)) {
          return res.status(409).json({
            message: `${email} already has an account for ${company.name} (DOT ${company.dotNumber}), and this application has DOT ${application.dotNumber}. If it is the same company, correct the DOT number on its profile first. If not, ask the applicant to apply with a different email.`,
          });
        }
        if (!hasMcNumber(company.mcNumber) && hasMcNumber(application.mcNumber)) {
          company = await storage.updateCompany(company.id, { mcNumber: application.mcNumber }) ?? company;
        }
      } else if (application.status === "approved" && application.companyId) {
        company = await storage.getCompany(application.companyId);
      }
      if (!company) {
        company = await storage.createCompany({
          name: application.companyName,
          ownerName: application.ownerName,
          authorizedUser: application.authorizedUser ?? undefined,
          email: application.email,
          mcNumber: application.mcNumber ?? undefined,
          dotNumber: application.dotNumber,
          phone: application.phone,
        });
      }

      // Someone who has proved they own this mailbox keeps their account and is
      // told to sign in. Anyone else gets an invite sent to the mailbox: that
      // includes an active account nobody verified, which may belong to
      // somebody who only typed the applicant's email. It is closed until the
      // invite is used, and the invite sets a new password.
      const signsIn = !!renterUser?.isActive && !!renterUser.emailVerifiedAt;
      const replacesSignUp = !!renterUser?.isActive && !signsIn;
      const invite = {
        companyId: company.id,
        password: "", // no password matches this until registration is complete
        isActive: false,
        inviteToken: randomBytes(32).toString("hex"),
        inviteExpiry: new Date(Date.now() + 48 * 60 * 60 * 1000), // 48 hours
      };
      if (!renterUser) {
        renterUser = await storage.createUser({
          ...invite,
          username: email,
          firstName: application.ownerName.split(" ")[0] || application.ownerName,
          lastName: application.ownerName.split(" ").slice(1).join(" ") || "",
          role: "renter",
        });
      } else if (signsIn) {
        if (renterUser.companyId !== company.id) await storage.updateUser(renterUser.id, { companyId: company.id });
      } else {
        await storage.updateUser(renterUser.id, { ...invite, passwordResetToken: null, passwordResetExpiry: null });
        await endUserSessions(renterUser.id);
      }

      // Certificates attached to the application become the company's. With
      // every needed one on file they count as submitted, so the renter has nothing to
      // upload and they are on the admin's list to review.
      const moved = await storage.moveApplicationDocuments(application.id, company.id);
      const received = (await storage.getDocuments(company.id)).filter((d) => !d.isAdminOnly).map((d) => d.type);
      if (moved.length && !missingDocs(received, company).length) {
        await storage.updateCompany(company.id, { docsStatus: "submitted", docsSubmittedAt: new Date() });
      } else {
        await reopenIncompleteDocuments(company.id);
      }

      // Update application status and link company
      const updated = await storage.updateRentalApplication(application.id, {
        status: "approved",
        companyId: company.id,
      });

      const emailSent = await emailed("approval", signsIn
        ? sendApplicationApprovedEmail(email, application.ownerName, application.id)
        : sendInviteEmail(email, application.ownerName, invite.inviteToken, { applicationId: application.id, received, mcNumber: company.mcNumber, replacesSignUp, expiresAt: invite.inviteExpiry }));

      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "application_approved",
        entityType: "rental_application",
        entityId: application.id,
        description: `Application approved for ${application.companyName}. ${signsIn ? "Sign-in email" : "Invite"} ${emailSent ? "sent to" : "could not be sent to"} ${email}${moved.length ? `. Documents from the application: ${docList(moved.map((d) => d.type))}` : ""}`,
        metadata: { companyId: company.id, userId: renterUser.id },
        isAdminEntry: true,
      });

      return res.json({ ...updated, emailSent });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin: reject ────────────────────────────────────────────────────
  const rejectSchema = z.object({ reason: z.string().optional() });

  app.post("/api/admin/applications/:id/reject", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { reason } = rejectSchema.parse(req.body);
      const application = await storage.getRentalApplication(req.params.id);
      if (!application) return res.status(404).json({ message: "Application not found" });

      const updated = await storage.updateRentalApplication(application.id, {
        status: "rejected",
        // Shown to the renter as the reason, so an earlier internal text must not stay here
        adminNotes: reason?.trim() || null,
      });

      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "application_rejected",
        entityType: "rental_application",
        entityId: application.id,
        description: `Application rejected for ${application.companyName}${reason ? `: ${reason}` : ""}`,
        metadata: { previousAdminNotes: application.adminNotes },
        isAdminEntry: true,
      });

      const emailSent = await emailed("rejection", sendRejectionEmail({
        id: application.id,
        companyName: application.companyName,
        ownerName: application.ownerName,
        email: application.email,
        phone: application.phone,
        dotNumber: application.dotNumber,
        mcNumber: application.mcNumber,
        intendedUse: application.intendedUse,
      }, reason));

      return res.json({ ...updated, emailSent });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin: request more info ─────────────────────────────────────────
  const needsInfoSchema = z.object({ message: z.string().min(1, "Message required") });

  app.post("/api/admin/applications/:id/needs-info", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { message } = needsInfoSchema.parse(req.body);
      const application = await storage.getRentalApplication(req.params.id);
      if (!application) return res.status(404).json({ message: "Application not found" });

      const updated = await storage.updateRentalApplication(application.id, { status: "needs_info" });

      // Store as admin note for the thread
      await storage.createAdminNote({
        authorId: req.session.userId!,
        entityType: "rental_application",
        entityId: application.id,
        body: `[More Info Request] ${message}`,
        isPinned: false,
        isShared: true,
      });

      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "application_needs_info",
        entityType: "rental_application",
        entityId: application.id,
        description: `More info requested from ${application.companyName}`,
        metadata: { message },
        isAdminEntry: true,
      });

      const emailSent = await emailed("more-info", sendMoreInfoRequest({
        id: application.id,
        renterToken: application.renterToken,
        companyName: application.companyName,
        ownerName: application.ownerName,
        email: application.email,
        phone: application.phone,
        dotNumber: application.dotNumber,
        mcNumber: application.mcNumber,
        intendedUse: application.intendedUse,
      }, message));

      return res.json({ ...updated, emailSent });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin: send COI request ──────────────────────────────────────────
  app.post("/api/admin/applications/:id/coi-request", requireAdmin, async (req: Request, res: Response) => {
    try {
      const application = await storage.getRentalApplication(req.params.id);
      if (!application) return res.status(404).json({ message: "Application not found" });

      // The email is all there is to this request, so without it nothing is recorded.
      const emailSent = await emailed("COI", sendCOIRequest({
        id: application.id,
        companyName: application.companyName,
        ownerName: application.ownerName,
        email: application.email,
        phone: application.phone,
        dotNumber: application.dotNumber,
        mcNumber: application.mcNumber,
        intendedUse: application.intendedUse,
      }));
      if (!emailSent) return res.status(502).json({ message: "The email could not be sent. The reason is in the email log." });

      await storage.createAdminNote({
        authorId: req.session.userId!,
        entityType: "rental_application",
        entityId: application.id,
        body: "[COI Request] Certificate of Insurance request sent to renter.",
        isPinned: false,
        isShared: true,
      });

      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "application_coi_requested",
        entityType: "rental_application",
        entityId: application.id,
        description: `COI request sent to ${application.companyName}`,
        isAdminEntry: true,
      });

      return res.json({ success: true });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin: re-run SAFER lookup ───────────────────────────────────────
  app.post("/api/admin/applications/:id/safer-refresh", requireAdmin, async (req: Request, res: Response) => {
    try {
      const application = await storage.getRentalApplication(req.params.id);
      if (!application) return res.status(404).json({ message: "Application not found" });
      if (!application.dotNumber) return res.status(400).json({ message: "No DOT number on application" });

      let safer = await lookupByDot(application.dotNumber);
      // MC fallback: if DOT lookup failed and an MC number is on file, try by MC
      if (!safer.success && application.mcNumber) {
        const mcResult = await lookupByMc(application.mcNumber);
        if (mcResult.success) safer = mcResult;
      }
      const saferJson = JSON.stringify(safer);
      await storage.updateRentalApplication(application.id, { saferData: saferJson });

      await logAuditEvent({
        req,
        userId: req.session.userId,
        actionType: "safer_refreshed",
        entityType: "rental_application",
        entityId: application.id,
        description: `Admin manually refreshed FMCSA SAFER data (${safer.success ? "success" : "failed"})`,
        isAdminEntry: true,
      });

      return res.json({ saferData: saferJson, parsed: safer });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin: global audit log — server-side filtered + paginated + enriched ──
  app.get("/api/admin/audit", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { entityType, entityId, actionType, userId, from, to, search, limit, offset } = req.query as Record<string, string | undefined>;

      const pageSize = Math.min(parseInt(limit ?? "50", 10), 500);
      const pageOffset = parseInt(offset ?? "0", 10);

      const fromDate = from ? new Date(from) : undefined;
      const toDate = to ? (() => { const d = new Date(to); d.setHours(23, 59, 59, 999); return d; })() : undefined;

      const [{ logs, total }, allUsers] = await Promise.all([
        storage.getAuditLogsFiltered({
          entityType,
          entityId,
          actionType,
          userId,
          from: fromDate,
          to: toDate,
          search: search?.trim() || undefined,
          limit: pageSize,
          offset: pageOffset,
        }),
        storage.listUsers().catch(() => []),
      ]);

      const userMap = new Map<string, string>(
        allUsers.map(u => [u.id, `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.username])
      );

      const enriched = logs.map(l => ({
        ...l,
        actorName: l.userId ? (userMap.get(l.userId) ?? "Unknown User") : "System",
      }));

      return res.json({ logs: enriched, total });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin: audit logs for an entity (enriched with actor name) ───────
  app.get("/api/admin/audit/:entityType/:entityId", requireAdmin, async (req: Request, res: Response) => {
    try {
      const logs = await storage.getAuditLogs(req.params.entityType, req.params.entityId);
      const allUsers = await storage.listUsers().catch(() => []);
      const userMap = new Map<string, string>(
        allUsers.map(u => [u.id, `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.username])
      );
      const enriched = logs.map(l => ({
        ...l,
        actorName: l.userId ? (userMap.get(l.userId) ?? "Unknown User") : "System",
      }));
      return res.json(enriched);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin: user management ───────────────────────────────────────────
  const ADMIN_ADDRESS_REFUSED = `An admin account must use an address at ${ADMIN_DOMAINS_TEXT}.`;

  app.get("/api/admin/users", requireAdmin, async (req: Request, res: Response) => {
    try {
      const all = await storage.listUsers();
      return res.json(all.map(u => ({
        id: u.id,
        email: u.username,
        firstName: u.firstName,
        lastName: u.lastName,
        role: u.role,
        isActive: u.isActive,
        invited: !u.isActive && !!u.inviteToken,
        inviteExpiry: u.inviteToken ? u.inviteExpiry : null,
        inviteCancelled: !u.inviteToken && neverRegistered(u),
        createdAt: u.createdAt,
      })));
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/admin/users/invite", requireAdmin, async (req: Request, res: Response) => {
    try {
      const inviteSchema = z.object({
        email: z.string().email("Valid email required"),
        firstName: z.string().min(1, "First name required"),
        lastName: z.string().min(1, "Last name required"),
        role: z.enum(["admin", "renter"]).default("admin"),
      });
      const { firstName, lastName, role, ...invite } = inviteSchema.parse(req.body);
      const email = invite.email.toLowerCase();
      const existing = await storage.getUserByEmail(email);
      if (existing) return res.status(409).json({ message: neverRegistered(existing) ? `${email} was invited before. Use ${existing.inviteToken ? "Resend invite" : "Invite again"} in the list below.` : `${email} already has an account.` });
      if (role === "admin" && !isAllowedAdminEmail(email)) return res.status(400).json({ message: ADMIN_ADDRESS_REFUSED });
      const user = await storage.createUser({
        username: email,
        password: randomBytes(32).toString("hex"), // placeholder; set on accept
        firstName,
        lastName,
        role,
        isActive: false, // activated when they set password
        ...newInvite(null),
      });
      const sent = await sendInvite(user);
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "admin_user_invited",
        entityType: "user",
        entityId: user.id,
        description: `Admin invited ${role} user: ${email} (${firstName} ${lastName})${sent.emailSent ? "" : ". The email could not be sent"}`,
        metadata: { role, email, emailSent: sent.emailSent },
        isAdminEntry: true,
      });
      return res.status(201).json({ id: user.id, email, firstName, lastName, role, isActive: false, ...sent });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // A new link each time; the old one stops working. The answer says whether the
  // email went out, and has the link when it did not.
  app.post("/api/admin/users/:id/resend-invite", requireAdmin, async (req: Request, res: Response) => {
    try {
      const target = await storage.getUser(req.params.id);
      if (!target) return res.status(404).json({ message: "User not found" });
      if (!neverRegistered(target)) return res.status(409).json({ message: "This account is already registered. Reload the page." });
      if (target.role === "admin" && !isAllowedAdminEmail(target.username)) return res.status(400).json({ message: ADMIN_ADDRESS_REFUSED });
      const sent = await renewInvite(target);
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "invite_resent",
        entityType: "user",
        entityId: target.id,
        description: `New ${target.role} invite ${sent.emailSent ? "sent to" : "made, but its email could not be sent to"} ${target.username}. Earlier links no longer work`,
        metadata: { role: target.role, email: target.username, emailSent: sent.emailSent },
        isAdminEntry: true,
      });
      return res.json({ id: target.id, email: target.username, ...sent });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.patch("/api/admin/users/:id/deactivate", requireAdmin, async (req: Request, res: Response) => {
    try {
      if (req.params.id === req.session.userId) {
        return res.status(400).json({ message: "You cannot deactivate your own account" });
      }
      const target = await storage.getUser(req.params.id);
      if (!target) return res.status(404).json({ message: "User not found" });
      const newActive = !target.isActive;
      if (newActive && target.inviteToken) {
        return res.status(400).json({ message: "This account has a pending invite. The user must complete registration first, or cancel the invite." });
      }
      // Its invite was cancelled. Opened like this, whoever has the mailbox could set a password with "Forgot password".
      if (newActive && neverRegistered(target)) {
        return res.status(409).json({ message: "This account was never registered. Use Invite again." });
      }
      const updated = await storage.updateUser(req.params.id, { isActive: newActive });
      if (!newActive) await endUserSessions(req.params.id);
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: newActive ? "admin_user_reactivated" : "admin_user_deactivated",
        entityType: "user",
        entityId: req.params.id,
        description: `Admin ${newActive ? "reactivated" : "deactivated"} user: ${target.username}`,
        metadata: { targetEmail: target.username, newState: newActive ? "active" : "inactive" },
        isAdminEntry: true,
      });
      return res.json({ id: updated!.id, email: updated!.username, isActive: updated!.isActive });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // Stops an invite that went to the wrong mailbox. Separate from deactivating,
  // so a click on an old page cannot close an account that was just registered.
  app.post("/api/admin/users/:id/cancel-invite", requireAdmin, async (req: Request, res: Response) => {
    try {
      const target = await storage.getUser(req.params.id);
      if (!target) return res.status(404).json({ message: "User not found" });
      if (target.isActive || !target.inviteToken) return res.status(409).json({ message: "This account has no pending invite. Reload the page." });
      await storage.updateUser(target.id, { inviteToken: null, inviteExpiry: null });
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "admin_invite_cancelled",
        entityType: "user",
        entityId: target.id,
        description: `Admin cancelled the invite of ${target.username}. The link no longer works`,
        metadata: { targetEmail: target.username, inviteExpiry: target.inviteExpiry, companyId: target.companyId },
        isAdminEntry: true,
      });
      return res.json({ success: true });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin dashboard ─────────────────────────────────────────────────
  app.get("/api/admin/dashboard", requireAdmin, async (req: Request, res: Response) => {
    try {
      const allTrailers = await storage.getTrailers(undefined, false);
      const pendingApps = await storage.listRentalApplications("pending");
      const allRentals = await storage.listRentals();
      const held = await storage.getOpenRentalsByTrailer();
      const activeRentals = allRentals.filter(r => r.status === "active" || r.status === "active_in_use");
      const mrr = monthlyRevenueCents(allRentals);
      const pendingPickups = activeRentals.filter(r => !r.pickupConfirmedAt).length;
      return res.json({
        totalTrailers: allTrailers.filter(t => t.status !== "inactive").length,
        availableTrailers: allTrailers.filter(t => isListable(t, held.get(t.id))).length,
        rentedTrailers: allTrailers.filter(t => t.status === "rented").length,
        pendingApplications: pendingApps.length,
        activeRentals: activeRentals.length,
        mrr,
        pendingPickups,
        utilizationRate: allTrailers.filter(t => t.status !== "inactive").length > 0
          ? Math.round((allTrailers.filter(t => t.status === "rented").length / allTrailers.filter(t => t.status !== "inactive").length) * 100)
          : 0,
      });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // GET /api/admin/fmcsa — standalone FMCSA SAFER lookup for admin portal
  app.get("/api/admin/fmcsa", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { dot, mc } = req.query as { dot?: string; mc?: string };
      if (!dot && !mc) return res.status(400).json({ message: "Provide dot or mc query param" });
      let result = null;
      if (dot) result = await lookupByDot(dot.trim());
      if ((!result || !result.success) && mc) result = await lookupByMc(mc.trim());
      return res.json(result ?? { success: false, error: "No result found" });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "FMCSA lookup failed" });
    }
  });

  // ── Renter dashboard ────────────────────────────────────────────────
  app.get("/api/dashboard", requireRenterAnyEmail, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(404).json({ message: "User not found" });
      const account = { id: user.id, email: user.username, firstName: user.firstName, lastName: user.lastName, role: user.role };
      if (!user.emailVerifiedAt) {
        return res.json({ user: account, emailVerified: false, rentals: [], documents: [], company: null, applications: [] });
      }
      const [userRentals, userDocs, company, rawApplications] = await Promise.all([
        user.companyId ? storage.listRentals(user.companyId) : Promise.resolve([] as Rental[]),
        user.companyId ? storage.getDocuments(user.companyId) : Promise.resolve([]),
        user.companyId ? storage.getCompany(user.companyId) : Promise.resolve(undefined),
        storage.listRentalApplicationsByEmail(user.username),
      ]);

      const rentals = await Promise.all(userRentals.map(async (stored) => {
        const r = await lapseIfDue(stored);
        const trailer = await storage.getTrailer(r.trailerId).catch(() => undefined);
        return {
          ...presentRentalToRenter(r),
          trailerName: formatUnitLabel(trailer),
          hasEngineHours: hasEngineHours(trailer),
          earlierAgreements: userDocs.filter((d) => d.rentalId === r.id && d.type === "agreement" && renterMayOpen(d))
            .map((d) => ({ id: d.id, fileName: d.fileName, url: fileLink("document", d.id) })),
        };
      }));

      // Enrich each application with trailer info, renter-visible notes, and audit history
      const applications = await Promise.all(
        rawApplications.map(async (app) => {
          const [trailer, notes, auditLogs] = await Promise.all([
            storage.getTrailer(app.trailerId).catch(() => undefined),
            storage.getAdminNotes("rental_application", app.id),
            storage.getAuditLogs("rental_application", app.id),
          ]);
          const shared = sharedNotes(notes);
          return {
            ...app,
            // Server-only fields
            saferData: undefined,
            renterToken: undefined,
            adminToken: undefined,
            archivedAt: undefined,
            // A reply does not change the status, so the newest message says whose turn it is.
            // The link went to this same confirmed address when the question was asked.
            replyPath: app.status === "needs_info" && app.renterToken && !shared[0]?.body.startsWith("[Renter Reply]")
              ? `/applications/respond/${app.renterToken}`
              : null,
            // Free text an admin can write at any time; it is the renter's only as a rejection reason
            adminNotes: app.status === "rejected" ? app.adminNotes : null,
            trailer: trailer
              ? {
                  id: trailer.id,
                  name: formatUnitLabel(trailer),
                  vin: trailer.vin,
                  priceMonthly: trailer.priceMonthly,
                  location: trailer.location,
                  primaryPhoto: trailer.photos?.find(p => p.isPrimary)?.url ?? trailer.photos?.[0]?.url ?? null,
                }
              : null,
            notes: shared,
            auditHistory: auditLogs.filter(l => !l.isAdminEntry).map(l => ({
              id: l.id,
              actionType: l.actionType,
              description: l.description,
              createdAt: l.createdAt,
            })),
          };
        })
      );

      return res.json({
        user: { ...account, companyId: user.companyId },
        emailVerified: true,
        rentals,
        documents: userDocs.filter(d => !d.isAdminOnly).map(presentDocument),
        company: company ?? null,
        applications,
      });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin invite token lookup (public) ─────────────────────────────
  app.get("/api/admin-invite/:token", async (req: Request, res: Response) => {
    try {
      const user = await storage.getUserByInviteToken(req.params.token);
      if (!user) return res.status(404).json({ message: "Invalid or expired invite link" });
      if (user.inviteExpiry && user.inviteExpiry < new Date()) {
        return res.status(410).json({ message: "This invite link has expired. Contact the admin for a new one." });
      }
      if (user.role !== "admin") {
        return res.status(403).json({ message: "This link is not for an admin invite." });
      }
      if (!isAllowedAdminEmail(user.username)) return res.status(403).json({ message: ADMIN_ADDRESS_REFUSED });
      return res.json({ email: user.username, firstName: user.firstName, lastName: user.lastName });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Activate admin account via invite (public) ───────────────────────
  const adminActivateSchema = z.object({
    inviteToken: z.string().min(1),
    password: z.string().min(8, "Password must be at least 8 characters"),
    firstName: z.string().min(1, "First name is required"),
    lastName: z.string().min(1, "Last name is required"),
    ageConfirmed: ageConfirmedSchema,
  });

  app.post("/api/auth/admin-activate", async (req: Request, res: Response) => {
    try {
      const { inviteToken, password, firstName, lastName } = adminActivateSchema.parse(req.body);
      const user = await storage.getUserByInviteToken(inviteToken);
      if (!user) return res.status(404).json({ message: "Invalid or expired invite link" });
      if (user.inviteExpiry && user.inviteExpiry < new Date()) {
        return res.status(410).json({ message: "This invite link has expired." });
      }
      if (user.role !== "admin") {
        return res.status(403).json({ message: "This link is not for an admin invite." });
      }
      // An invite from before this rule. Whoever reads that mailbox must not become an admin.
      if (!isAllowedAdminEmail(user.username)) return res.status(403).json({ message: ADMIN_ADDRESS_REFUSED });

      const hashed = await bcrypt.hash(password, 10);
      const updated = await storage.updateUser(user.id, {
        password: hashed,
        firstName,
        lastName,
        isActive: true,
        emailVerifiedAt: new Date(), // the link was sent to this address
        inviteToken: null,
        inviteExpiry: null,
        ageConfirmedAt: new Date(),
      });
      if (!updated) return res.status(500).json({ message: "Failed to activate account" });

      await logAuditEvent({
        req,
        userId: updated.id,
        actionType: "admin_account_activated",
        entityType: "user",
        entityId: updated.id,
        description: `Admin account activated for ${updated.username}`,
        isAdminEntry: true,
      });

      const adminPayload = { id: updated.id, email: updated.username, firstName: updated.firstName, lastName: updated.lastName, role: updated.role };
      req.session.regenerate((err) => {
        if (err) { console.error("[session] regenerate error:", err); return res.status(500).json({ message: "Session error" }); }
        req.session.userId = updated.id;
        req.session.userRole = updated.role;
        req.session.save((err) => {
          if (err) { console.error("[session] save error:", err); return res.status(500).json({ message: "Session error" }); }
          return res.json(adminPayload);
        });
      });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Invite validation (public) ──────────────────────────────────────
  app.get("/api/invite/:token", async (req: Request, res: Response) => {
    try {
      const user = await storage.getUserByInviteToken(req.params.token);
      if (!user) return res.status(404).json({ message: "Invalid or expired invite link" });
      if (user.inviteExpiry && user.inviteExpiry < new Date()) {
        return res.status(410).json({ message: "This invite link has expired. Please contact Deluxe Logistics for a new invite." });
      }
      if (user.role !== "renter") return res.status(403).json({ message: "This link is not for a renter account." });
      // Return just enough info for pre-filling the registration form
      const company = user.companyId ? await storage.getCompany(user.companyId) : null;
      const onFile = company ? (await storage.getDocuments(company.id)).filter((d) => !d.isAdminOnly).map((d) => d.type) : [];
      return res.json({
        email: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
        companyName: company?.name ?? "",
        documentsNeeded: company ? missingDocs(onFile, company) : [],
      });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Complete registration via invite (public) ───────────────────────
  const registerInviteSchema = z.object({
    inviteToken: z.string().min(1),
    password: z.string().min(8, "Password must be at least 8 characters"),
    firstName: z.string().min(1, "First name is required"),
    lastName: z.string().min(1, "Last name is required"),
    driverLicenseNumber: z.string().min(1, "Driver's license number is required"),
    ageConfirmed: ageConfirmedSchema,
  });

  app.post("/api/auth/register-invite", async (req: Request, res: Response) => {
    try {
      const { inviteToken, password, firstName, lastName, driverLicenseNumber } = registerInviteSchema.parse(req.body);
      const user = await storage.getUserByInviteToken(inviteToken);
      if (!user) return res.status(404).json({ message: "Invalid or expired invite link" });
      if (user.inviteExpiry && user.inviteExpiry < new Date()) {
        return res.status(410).json({ message: "This invite link has expired. Please contact Deluxe Logistics for a new invite." });
      }
      if (user.role !== "renter") return res.status(403).json({ message: "This link is not for a renter account." });

      const hashed = await bcrypt.hash(password, 10);
      // Activating would bring back any session opened before the invite, by
      // whoever signed up with this email then.
      await endUserSessions(user.id);
      const updatedUser = await storage.updateUser(user.id, {
        password: hashed,
        firstName,
        lastName,
        isActive: true,
        emailVerifiedAt: new Date(), // the link was sent to this address
        inviteToken: null,
        inviteExpiry: null,
        ageConfirmedAt: new Date(),
      });
      if (!updatedUser) return res.status(500).json({ message: "Failed to activate account" });

      // Save driver's license number to company
      if (user.companyId) {
        await storage.updateCompany(user.companyId, { driverLicenseNumber }).catch(() => { /* non-fatal */ });
      }

      await logAuditEvent({
        req,
        userId: updatedUser.id,
        actionType: "account_registered",
        entityType: "user",
        entityId: updatedUser.id,
        description: `Renter account activated for ${updatedUser.username}`,
        isAdminEntry: false,
      });

      // Auto log in with session regeneration
      const invitePayload = { id: updatedUser.id, email: updatedUser.username, firstName: updatedUser.firstName, lastName: updatedUser.lastName, role: updatedUser.role };
      req.session.regenerate((err) => {
        if (err) { console.error("[session] regenerate error:", err); return res.status(500).json({ message: "Session error" }); }
        req.session.userId = updatedUser.id;
        req.session.userRole = updatedUser.role;
        req.session.save((err) => {
          if (err) { console.error("[session] save error:", err); return res.status(500).json({ message: "Session error" }); }
          return res.json(invitePayload);
        });
      });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Documents — renter ───────────────────────────────────────────────
  app.get("/api/documents", requireRenter, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUser(req.session.userId!);
      if (!user?.companyId) return res.json([]);
      const docs = await storage.getDocuments(user.companyId);
      return res.json(docs.filter(d => !d.isAdminOnly).map(presentDocument));
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  const docUploadSchema = z.object({
    type: z.enum(["coi", "certificate_of_authority", "drivers_license"]),
  });

  app.post("/api/documents/upload", requireRenter, uploadDoc.single("file"), async (req: Request, res: Response) => {
    try {
      const { type } = docUploadSchema.parse(req.body);
      if (!req.file) return res.status(400).json({ message: "No file provided" });
      const user = await storage.getUser(req.session.userId!);
      if (!user?.companyId) return res.status(400).json({ message: "No company account linked. Please contact admin." });
      if (!isCloudinaryConfigured()) {
        return res.status(503).json({ message: "Document storage not configured. Please set Cloudinary environment variables." });
      }
      const url = await uploadPrivateDocument(req.file.buffer, `documents/${type}`);

      const doc = await storage.createDocument({
        companyId: user.companyId,
        type,
        url,
        fileName: req.file.originalname,
        isAdminOnly: false,
        uploadedBy: user.id,
      });

      // Option B: if docs were already reviewed/submitted, a new upload means the
      // set changed. Drop back to "not_submitted" so the renter must re-submit
      // (which re-notifies the admin). We don't notify on the raw upload itself.
      const company = await storage.getCompany(user.companyId);
      if (company && company.docsStatus !== "not_submitted") {
        await storage.updateCompany(user.companyId, { docsStatus: "not_submitted", docsSubmittedAt: null });
      }

      await logAuditEvent({
        req,
        userId: user.id,
        actionType: "document_uploaded",
        entityType: "company",
        entityId: user.companyId,
        description: `Document uploaded: ${docLabel(type)} (${req.file.originalname})`,
        isAdminEntry: false,
      });

      return res.json(presentDocument(doc));
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      if (err instanceof FileRejectedError) return res.status(400).json({ message: err.message });
      console.error(err);
      return res.status(500).json({ message: "Upload failed" });
    }
  });

  // Renter explicitly submits their uploaded documents for review. Uploading a
  // file only stores it; THIS is what notifies the admin. Re-submitting after a
  // prior submission (option B) re-notifies with resubmission=true.
  app.post("/api/documents/submit", requireRenter, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUser(req.session.userId!);
      if (!user?.companyId) return res.status(400).json({ message: "No company account linked. Please contact admin." });

      const company = await storage.getCompany(user.companyId);
      if (!company) return res.status(404).json({ message: "Company not found" });

      const companyDocs = await storage.getDocuments(user.companyId);
      const renterDocs = companyDocs.filter(d => !d.isAdminOnly);

      // Guard: every required document must be present before submit.
      const missing = missingDocs(renterDocs.map(d => d.type), company);
      if (missing.length > 0) {
        return res.status(400).json({ message: `Still needed: ${docList(missing)}` });
      }

      // A second click. A new file would have reset the status.
      if (company.docsStatus === "submitted") return res.json({ success: true, docsStatus: "submitted", resubmission: false });

      // The status alone cannot tell: uploading a new file resets it.
      const resubmission = company.docsStatus !== "not_submitted"
        || await storage.hasAuditLog({ entityType: "company", entityId: company.id, actionTypes: ["documents_submitted"] });
      const application = (await storage.listRentalApplicationsByEmail(user.username)).find(a => a.companyId === company.id);
      await storage.updateCompany(user.companyId, {
        docsStatus: "submitted",
        docsSubmittedAt: new Date(),
      });

      const payload = {
        companyId: user.companyId,
        companyName: company.name,
        renterEmail: company.email,
        alsoTo: user.username,
        renterName: [user.firstName, user.lastName].filter(Boolean).join(" ") || company.ownerName,
        documents: renterDocs.map(d => ({ type: d.type, fileName: d.fileName })),
        resubmission,
        applicationId: application?.id,
      };

      // Fire-and-forget, like the deposit / engine-hours admin emails.
      sendDocumentsSubmittedAdminEmail(payload).catch(err => console.error("[documents/submit] admin email failed:", err));
      sendDocumentsReceivedRenterEmail(payload).catch(err => console.error("[documents/submit] renter email failed:", err));

      await logAuditEvent({
        req,
        userId: user.id,
        actionType: resubmission ? "documents_resubmitted" : "documents_submitted",
        entityType: "company",
        entityId: user.companyId,
        description: `Documents ${resubmission ? "re-submitted" : "submitted"} for review (${renterDocs.length} file${renterDocs.length === 1 ? "" : "s"})`,
        isAdminEntry: false,
      });

      return res.json({ success: true, docsStatus: "submitted", resubmission });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Submit failed" });
    }
  });

  app.delete("/api/documents/:id", requireRenter, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUser(req.session.userId!);
      const doc = await storage.getDocument(req.params.id);
      if (!doc) return res.status(404).json({ message: "Document not found" });
      if (!doc.companyId || doc.companyId !== user?.companyId) return res.status(403).json({ message: "Not authorized" });
      if (doc.isAdminOnly) return res.status(403).json({ message: "Cannot delete admin-only document" });
      if (doc.rentalId) return res.status(409).json({ message: "This is a signed record of your rental, so it stays on file." });
      if (!renterMayDelete(doc) || !(await storage.deleteUnreviewedDocument(doc.id))) {
        return res.status(409).json({ message: "We have already reviewed this document, so it stays on file. To change it, upload a new version and submit it for review." });
      }
      await deleteFromCloudinary(doc.url);
      await reopenIncompleteDocuments(doc.companyId);
      await logAuditEvent({
        req,
        userId: user!.id,
        actionType: "document_deleted",
        entityType: "company",
        entityId: doc.companyId!,
        description: `Document removed by renter: ${docLabel(doc.type)} (${doc.fileName})`,
      });
      return res.json({ success: true });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin: company profile ───────────────────────────────────────────
  app.get("/api/admin/companies/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const company = await storage.getCompany(req.params.id);
      if (!company) return res.status(404).json({ message: "Company not found" });
      const [docs, renter] = await Promise.all([storage.getDocuments(req.params.id), storage.getRenterOfCompany(company.id)]);
      return res.json({ company, documents: docs.map(presentDocument), account: accountState(renter) });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  const updateCompanySchema = z.object({
    name: z.string().min(1).optional(),
    ownerName: z.string().optional(),
    authorizedUser: z.string().optional().nullable(),
    email: z.string().email().optional(),
    mcNumber: z.string().optional().nullable(),
    dotNumber: z.string().optional().nullable(),
    phone: z.string().optional(),
    address: z.string().optional().nullable(),
    driverLicenseNumber: z.string().optional().nullable(),
  });

  // Admin marks a company's submitted documents as reviewed (clears the
  // "awaiting review" state). Separate from the generic company PATCH so it is
  // not treated as an admin field-override.
  app.post("/api/admin/companies/:id/documents/review", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { docsSubmittedAt } = z.object({ docsSubmittedAt: z.string().datetime() }).parse(req.body);
      if (!(await storage.getCompany(req.params.id))) return res.status(404).json({ message: "Company not found" });
      const company = await storage.markDocsReviewedIf(req.params.id, new Date(docsSubmittedAt));
      if (!company) return res.status(409).json({ message: "The renter's documents changed since you opened this page. Reload it and look at them again." });
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "documents_reviewed_by_admin",
        entityType: "company",
        entityId: req.params.id,
        description: "Documents marked reviewed",
        isAdminEntry: true,
      });
      return res.json(company);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Reload the page and look at the documents again." });
      console.error(err);
      return res.status(500).json({ message: "Review failed" });
    }
  });

  app.patch("/api/admin/companies/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const updates = updateCompanySchema.parse(req.body);

      // Track which fields were admin-entered at the field level
      const existing = await storage.getCompany(req.params.id);
      if (!existing) return res.status(404).json({ message: "Company not found" });
      const prevOverrides: Record<string, boolean> = JSON.parse(existing.adminOverrideFields ?? "{}");
      const newOverrides = { ...prevOverrides };
      for (const key of Object.keys(updates)) {
        if (updates[key as keyof typeof updates] !== undefined) {
          newOverrides[key] = true;
        }
      }

      let company = await storage.updateCompany(req.params.id, {
        ...updates,
        adminOverrideFields: JSON.stringify(newOverrides),
      });
      if (!company) return res.status(404).json({ message: "Company not found" });
      // An MC number makes the certificate of authority needed too.
      const nowNeeded = await reopenIncompleteDocuments(company.id);
      if (nowNeeded.length) company = (await storage.getCompany(company.id)) ?? company;
      const changedFields = Object.keys(updates);
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const key of changedFields) {
        before[key] = (existing as Record<string, unknown>)[key] ?? null;
        after[key] = (updates as Record<string, unknown>)[key] ?? null;
      }
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "company_edited_by_admin",
        entityType: "company",
        entityId: req.params.id,
        description: `Admin updated company profile for ${company.name}: ${changedFields.join(", ")}${nowNeeded.length ? `. The renter now has to upload their ${docList(nowNeeded)} and submit again` : ""}`,
        metadata: { fields: changedFields, before, after },
        isAdminEntry: true,
      });
      return res.json(company);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Admin: upload document for company ──────────────────────────────
  app.post("/api/admin/companies/:id/documents", requireAdmin, uploadDoc.single("file"), async (req: Request, res: Response) => {
    try {
      // Note: "registration" is trailer-bound (trailers.registrationUrl), not a company document type
      const typeSchema = z.object({ type: z.enum(["coi", "certificate_of_authority", "drivers_license", "agreement"]), isAdminOnly: z.string().optional() });
      const { type, isAdminOnly } = typeSchema.parse(req.body);
      if (!req.file) return res.status(400).json({ message: "No file provided" });

      if (!(await storage.getCompany(req.params.id))) return res.status(404).json({ message: "Company not found" });

      if (!isCloudinaryConfigured()) return res.status(503).json({ message: "Document storage not configured." });
      const url = await uploadPrivateDocument(req.file.buffer, `documents/${type}`);

      const doc = await storage.createDocument({
        companyId: req.params.id,
        type,
        url,
        fileName: req.file.originalname,
        isAdminOnly: isAdminOnly === "true",
        uploadedBy: req.session.userId,
        reviewedAt: new Date(),
      });

      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "document_uploaded_by_admin",
        entityType: "company",
        entityId: req.params.id,
        description: `Admin uploaded document: ${docLabel(type)} (${req.file.originalname})`,
        isAdminEntry: true,
      });

      return res.json(presentDocument(doc));
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      if (err instanceof FileRejectedError) return res.status(400).json({ message: err.message });
      console.error(err);
      return res.status(500).json({ message: "Upload failed" });
    }
  });

  // ── Admin: remove a document ─────────────────────────────────────────
  app.delete("/api/admin/documents/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const doc = await storage.getDocument(req.params.id);
      if (!doc) return res.status(404).json({ message: "Document not found" });
      if (doc.rentalId) return res.status(409).json({ message: "This is a signed record of a rental, so it stays on file." });
      await storage.deleteDocument(doc.id);
      await deleteFromCloudinary(doc.url);
      const needed = doc.companyId ? await reopenIncompleteDocuments(doc.companyId) : [];
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "document_deleted_by_admin",
        ...(doc.companyId ? { entityType: "company", entityId: doc.companyId } : { entityType: "rental_application", entityId: doc.applicationId ?? undefined }),
        description: `Admin removed document: ${docLabel(doc.type)} (${doc.fileName})${needed.length ? `. The renter has to upload their ${docList(needed)} and submit again` : ""}`,
        metadata: { documentId: doc.id, type: doc.type, fileName: doc.fileName, uploadedBy: doc.uploadedBy, uploadedAt: doc.createdAt, reviewedAt: doc.reviewedAt },
        isAdminEntry: true,
      });
      return res.json({ success: true });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Agreements ──────────────────────────────────────────────────────────
  // GET /api/agreements/:rentalId — renter views their agreement
  app.get("/api/agreements/:rentalId", requireRenter, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUser(req.session.userId!);
      const rental = await storage.getRental(req.params.rentalId);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      if (rental.companyId !== user?.companyId) return res.status(403).json({ message: "Not authorized" });

      const trailer = await storage.getTrailer(rental.trailerId);
      const company = rental.companyId ? await storage.getCompany(rental.companyId) : null;

      return res.json({ rental: presentRentalToRenter(rental), trailer: trailer ? presentTrailer(trailer) : null, company: company ?? null });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // POST /api/agreements/:rentalId/sign — renter signs agreement
  const signAgreementSchema = z.object({
    signedByName: z.string().min(2, "Please enter your full legal name"),
    agreed: z.boolean().refine(v => v === true, "You must agree to the terms"),
    signatureImage: z.string().min(1, "A signature is required").max(200000, "Signature image too large"), // base64 PNG data URL — required
    // Required for a first agreement; one that changes an active rental keeps its dates.
    pickupDate: z.string().datetime("Please select a valid pickup date and time").optional(),
    // The version on the renter's screen, so nobody signs terms changed since.
    agreementVersion: z.number({ required_error: "This page is out of date. Reload it and sign again." }).int(),
  });

  app.post("/api/agreements/:rentalId/sign", requireRenter, async (req: Request, res: Response) => {
    try {
      const { signedByName, agreed, signatureImage, agreementVersion, ...body } = signAgreementSchema.parse(req.body);
      if (!agreed) return res.status(400).json({ message: "Agreement not accepted" });

      const user = await storage.getUser(req.session.userId!);
      const stored = await storage.getRental(req.params.rentalId);
      if (!stored) return res.status(404).json({ message: "Rental not found" });
      // Priced as the renter reads it: a higher price waits on the rental for this signature.
      const rental = termsToSign(stored);
      if (rental.companyId !== user?.companyId) return res.status(403).json({ message: "Not authorized" });
      if (!canBeSigned(rental)) {
        return res.status(409).json({ message: "This agreement has already been signed or is no longer pending." });
      }
      if (agreementVersion !== rental.agreementVersion) {
        return res.status(409).json({ message: "This agreement was updated after you opened it. Reload the page to read and sign the current version." });
      }
      // An active rental whose terms changed: it carries on, and only the signature is new.
      const amendment = needsNewSignature(rental);
      if (!amendment && !body.pickupDate) return res.status(400).json({ message: "Please select a valid pickup date and time" });
      const pickupDate = amendment ? rental.pickupDate : new Date(body.pickupDate!);
      const pickupStr = pickupDate?.toLocaleString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: COMPANY.timeZone, timeZoneName: "short" });

      const trailer = await storage.getTrailer(rental.trailerId).catch(() => null);
      const company = rental.companyId ? await storage.getCompany(rental.companyId).catch(() => null) : null;

      const signaturePng = Buffer.from(signatureImage.replace(/^data:image\/\w+;base64,/, ""), "base64");
      if (!isPng(signaturePng)) return res.status(400).json({ message: "The signature could not be read. Please sign again." });

      // Required artifact. A failed upload throws, so the rental does not move on without it.
      let signatureUrl: string | undefined;
      if (isCloudinaryConfigured()) {
        signatureUrl = await uploadPrivateImage(signaturePng, `signatures/${req.params.rentalId}`);
      } else {
        // Cloudinary not configured (dev/test mode) — log warning but continue without persisted URL
        console.warn("[signature] Cloudinary not configured — signature not persisted to storage");
      }

      const signedAt = new Date();
      // Generate signed agreement HTML document and upload — propagates on failure to prevent status advancement
      let agreementUrl: string | undefined;
      if (isCloudinaryConfigured()) {
          const agreementHtml = signedAgreementHtml({
            rental, trailer, company, renterEmail: user!.username, amendment, signedByName, signedAt, pickupText: pickupStr, signaturePng, ipAddress: req.ip,
          });
          agreementUrl = await uploadPrivateHtml(agreementHtml, "agreements");
          // ↑ Throws on failure — intentionally propagates, preventing status advancement without stored artifact
      } else {
        console.warn("[agreement] Cloudinary not configured — agreement document not persisted");
      }

      let updated: Rental | undefined;
      try {
        updated = await recordSignature(stored, {
          signedAt, signedByName, pickupDate, agreementUrl: agreementUrl ?? null, signatureUrl: signatureUrl ?? null,
        }, { userId: user!.id, isAdminEntry: false, ipAddress: req.ip });
      } catch (err) {
        // Nothing was signed, so the copies made for it go.
        if (signatureUrl) await deleteFromCloudinary(signatureUrl);
        if (agreementUrl) await deleteFromCloudinary(agreementUrl);
        if (!(err instanceof RefusedError)) throw err;
        console.error(`[agreement] rental ${stored.id}: signature not recorded:`, err.message);
        return res.status(err.status).json({ message: `Your signature was not recorded because the new monthly amount could not be set up. Please try again in a few minutes, or write to ${COMPANY.email}.` });
      }
      if (!updated) {
        // Submitted twice, or edited or cancelled meanwhile: keep the copy already on file.
        if (signatureUrl) await deleteFromCloudinary(signatureUrl);
        if (agreementUrl) await deleteFromCloudinary(agreementUrl);
        return res.status(409).json({ message: "This agreement was signed or changed in the meantime. Reload the page to see where it stands." });
      }

      await logAuditEvent({
        req,
        userId: user!.id,
        actionType: "agreement_signed",
        entityType: "rental",
        entityId: req.params.rentalId,
        description: `${amendment ? "Changed rental agreement" : "Rental agreement"} (version ${rental.agreementVersion}) signed by ${signedByName}: ${formatCents(monthlyTotalCents(rental))}/mo${pickupStr ? `, pickup ${pickupStr}` : ""}`,
        metadata: { termsVersion: AGREEMENT_TERMS_VERSION, agreementStored: !!agreementUrl, signatureStored: !!signatureUrl, pickupDate, agreementVersion, monthlyRate: rental.monthlyRate, servicePlanMonthly: rental.servicePlanMonthly, trailerId: rental.trailerId },
        isAdminEntry: false,
      });

      // Send emails (non-blocking)
      sendAgreementSignedEmails({
        rentalId: req.params.rentalId,
        companyName: company?.name ?? "Unknown Company",
        renterEmail: company?.email ?? user!.username,
        alsoTo: user!.username,
        renterName: `${user!.firstName} ${user!.lastName}`,
        ...trailerFields(trailer),
        monthlyRate: rental.monthlyRate,
        servicePlanMonthly: rental.servicePlanMonthly,
        reserveFeeAmount: rental.reserveFeeAmount,
        signedAt,
        signedByName,
        pickupDate: pickupDate ?? undefined,
        amendment,
      }).catch(e => console.error("[email] agreement signed email failed:", e));

      return res.json({ success: true, rental: presentRentalToRenter(updated) });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message ?? "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // Admin: create one-off invoice for a rental customer
  app.post("/api/admin/rentals/:id/create-invoice", requireAdmin, async (req: Request, res: Response) => {
    let claimed: string | null = null; // set while a failure may be tried again
    try {
      const { amount, description, requestId } = z.object({
        amount: z.number().int().min(100, "Minimum $1.00"),
        description: z.string().min(3).max(200),
        // Made by the page when the form opens, so a second click is the same request.
        requestId: z.string().uuid({ message: "Reload the page and try again" }),
      }).parse(req.body);

      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      if (!rental.stripeCustomerId) {
        return res.status(400).json({ message: "No Stripe customer on file for this rental" });
      }
      const onceKey = `admin_invoice_${rental.id}_${requestId}`;
      const claim = await storage.claimOnce(onceKey, "admin_invoice");
      if (claim === "busy") return res.status(409).json({ message: "This invoice is already being sent." });
      if (claim === "done") return res.json({ success: true, repeated: true });
      claimed = onceKey;

      const stripe = await getUncachableStripeClient();

      // The invoice first, then its line: a line without an invoice waits on the
      // customer and is charged with the next month's rent.
      const invoice = await stripe.invoices.create({
        customer: rental.stripeCustomerId,
        collection_method: "send_invoice",
        days_until_due: 7,
        pending_invoice_items_behavior: "exclude",
        metadata: { rentalId: rental.id },
      });
      try {
        await stripe.invoiceItems.create({
          customer: rental.stripeCustomerId,
          invoice: invoice.id,
          amount,
          currency: "usd",
          description,
          metadata: { rentalId: rental.id, type: "admin_invoice" },
        });
        const { total } = await stripe.invoices.retrieve(invoice.id);
        if (total !== amount) throw new Error(`Stripe totalled the invoice at ${formatCents(total)} instead of ${formatCents(amount)}. It was not sent.`);
      } catch (err) {
        // Deleting a draft deletes its line with it.
        await stripe.invoices.del(invoice.id).catch((e: unknown) => console.error(`[invoice] draft ${invoice.id} could not be deleted:`, e));
        throw err;
      }

      await stripe.invoices.finalizeInvoice(invoice.id);
      // It exists now, so another try would charge the renter twice.
      await storage.finishOnce(onceKey);
      claimed = null;
      const emailSent = await stripe.invoices.sendInvoice(invoice.id).then(() => true, (err) => {
        console.error(`[invoice] ${invoice.id} was created but Stripe did not email it:`, err);
        return false;
      });

      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "admin_invoice_created",
        entityType: "rental",
        entityId: rental.id,
        description: `Admin created one-off invoice $${(amount / 100).toFixed(2)} — "${description}" (Stripe invoice: ${invoice.id})${emailSent ? "" : ". Stripe could not email it to the renter"}`,
        isAdminEntry: true,
      });

      return res.json({ success: true, invoiceId: invoice.id, emailSent });
    } catch (err: unknown) {
      if (claimed) await storage.releaseOnce(claimed).catch((e) => console.error("[invoice] could not release the request:", e));
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message ?? "Invalid input", errors: err.errors });
      console.error("Admin create-invoice error:", err);
      return res.status(500).json({ message: err instanceof Error ? err.message : "Failed to create invoice" });
    }
  });

  // Admin: retry/create subscription for a rental (if auto-creation failed)
  app.post("/api/admin/rentals/:id/create-subscription", requireAdmin, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      if (!rental.stripeCustomerId) {
        return res.status(400).json({ message: "No Stripe customer on file for this rental" });
      }
      if (rental.stripeSubscriptionId) {
        return res.status(400).json({ message: "Subscription already exists" });
      }
      if (!rental.depositPaid || !["active", "active_in_use"].includes(rental.status)) {
        return res.status(409).json({ message: "Monthly billing starts only on an active rental whose first payment is recorded." });
      }
      if (!rental.startDate) {
        return res.status(409).json({ message: "Monthly billing starts by itself when the pickup is confirmed: the first payment covers the 30 days from it." });
      }
      // Never enroll a renter who has not agreed to the renewal terms. The
      // dashboard's "Set Up Monthly Billing" path records consent and creates
      // the subscription through Checkout; this retry is only for rentals
      // whose consent is on file but whose auto-creation failed.
      if (!rental.renewalConsentAt) {
        return res.status(409).json({
          message: "No renewal consent on file for this rental. The renter must start monthly billing from their dashboard; it cannot be created for them.",
        });
      }

      const stripe = await getUncachableStripeClient();
      // Bill the card that made the first payment, unless the customer already
      // has a default (they may have changed cards since).
      const customer = await stripe.customers.retrieve(rental.stripeCustomerId);
      if (!customer.deleted && !customer.invoice_settings?.default_payment_method) {
        const intent = await findIntent(stripe, rental.stripeDepositIntentId);
        const card = intent?.status === "succeeded" ? paymentFromIntent(intent).paymentMethodId : undefined;
        if (card) await stripe.customers.update(rental.stripeCustomerId, { invoice_settings: { default_payment_method: card } });
      }
      const { subscriptionId } = await createMonthlySubscription(stripe, rental, rental.stripeCustomerId);

      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "subscription_created_by_admin",
        entityType: "rental",
        entityId: rental.id,
        description: `Admin manually created monthly subscription ${subscriptionId} (retry)`,
        isAdminEntry: true,
      });

      return res.json({ success: true, subscriptionId });
    } catch (err: unknown) {
      console.error("Admin create-subscription error:", err);
      return res.status(500).json({ message: err instanceof Error ? err.message : "Failed to create subscription" });
    }
  });

  // Admin: cancel subscription for a rental
  app.post("/api/admin/rentals/:id/cancel-subscription", requireAdmin, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      if (!rental.stripeSubscriptionId) {
        return res.status(400).json({ message: "No active subscription for this rental" });
      }

      // Cancels in Stripe (tolerating one Stripe already ended), clears the
      // id, keeps the end date for the dashboard and revokes the renewal
      // consent, so the Create Subscription button cannot re-enrol the
      // renter on the old agreement.
      await cancelSubscriptionNow(rental, { how: "admin cancel", userId: req.session.userId!, isAdminEntry: true, ipAddress: req.ip });

      return res.json({ success: true });
    } catch (err: unknown) {
      console.error("Cancel subscription error:", err);
      return res.status(500).json({ message: err instanceof Error ? err.message : "Failed to cancel subscription" });
    }
  });

  // ── Renter asks to cancel before the pickup ──────────────────────────
  // Only a request: an admin cancels the rental, which also refunds it.
  app.post("/api/rentals/:id/cancel-request", requireRenter, async (req: Request, res: Response) => {
    try {
      const { note } = z.object({ note: z.string().trim().max(500, "Please keep it under 500 characters").optional() }).parse(req.body);
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      const user = await storage.getUser(req.session.userId!);
      if (!user || user.companyId !== rental.companyId) return res.status(403).json({ message: "Access denied" });
      const { requestedAt, repeated } = await requestCancellation(rental, note || null, user, { userId: user.id, isAdminEntry: false, ipAddress: req.ip });
      return res.json({ requestedAt: requestedAt.toISOString(), alreadyRequested: repeated });
    } catch (err: unknown) {
      if (err instanceof RefusedError) return res.status(err.status).json({ message: err.message });
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message ?? "Invalid input" });
      console.error("Cancel request error:", err);
      return res.status(500).json({ message: "Your request could not be sent. Please try again or contact us." });
    }
  });

  // ── Renter cancels monthly billing (30 days notice, binding) ─────────
  // The signed agreement is month-to-month with 30 days written notice to
  // terminate, so an online request is immediate and binding and takes effect
  // at the LATER of the current period end and 30 days from the request.
  // A renewal within the 30 days is billed in full, so Stripe keeps the
  // subscription, without another charge, to the end of that month. The webhook's
  // customer.subscription.deleted event marks the actual end; the rental
  // itself stays active until the return. Idempotent: a repeat request returns
  // the stored end date and sends nothing.
  app.post("/api/rentals/:id/cancel-subscription", requireRenter, async (req: Request, res: Response) => {
    const ALREADY_ENDED = "Monthly billing for this rental is no longer active in Stripe. Contact us if you need help.";
    try {
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      const user = await storage.getUser(req.session.userId!);
      if (!user || user.companyId !== rental.companyId) {
        return res.status(403).json({ message: "Access denied" });
      }
      if (!isLive(rental)) {
        return res.status(409).json({ message: "This rental is not active, so there is no notice to give." });
      }
      if (beforePickup(rental)) {
        return res.status(409).json({ message: "You have not picked up the trailer, so no notice is needed. Ask us to cancel the rental from your dashboard." });
      }
      // Nothing in Stripe to schedule, for example because it was paid outside the site.
      if (!rental.stripeSubscriptionId) {
        const { endsAt, repeated } = await recordNotice(rental, user, { userId: user.id, isAdminEntry: false, ipAddress: req.ip });
        return res.json({ endsAt: endsAt.toISOString(), alreadyRequested: repeated });
      }
      if (rental.subscriptionCancelRequestedAt && rental.subscriptionEndsAt) {
        return res.json({ endsAt: rental.subscriptionEndsAt.toISOString(), alreadyRequested: true });
      }

      const stripe = await getUncachableStripeClient();
      let current: Stripe.Subscription;
      try {
        current = await stripe.subscriptions.retrieve(rental.stripeSubscriptionId);
      } catch (stripeErr: unknown) {
        const code = (stripeErr as { code?: string }).code;
        if (code === "resource_missing") {
          // The row is stale (a .deleted webhook was missed): record the end
          // so the dashboard stops showing a subscription that is gone.
          await markSubscriptionEnded(rental, { subscriptionId: rental.stripeSubscriptionId, endedAt: new Date(), how: "found missing in Stripe when the renter tried to cancel" });
          return res.status(409).json({ message: ALREADY_ENDED });
        }
        throw stripeErr;
      }
      if (!isLiveSubscription(current)) {
        await markSubscriptionEnded(rental, { subscriptionId: rental.stripeSubscriptionId, endedAt: current.ended_at ? new Date(current.ended_at * 1000) : new Date(), how: "found already ended in Stripe when the renter tried to cancel" });
        return res.status(409).json({ message: ALREADY_ENDED });
      }

      const now = new Date();
      const noticeEnd = new Date(now.getTime() + CANCELLATION_NOTICE_DAYS * 24 * 60 * 60 * 1000);

      // Stripe already has a cancellation scheduled (set in the Stripe
      // dashboard, or by an earlier request whose DB write was lost): mirror
      // its date, no new emails or audit.
      if (current.cancel_at_period_end || current.cancel_at) {
        const endsAt = scheduledEnd(current) ?? rental.subscriptionEndsAt ?? noticeEnd;
        await storage.updateRental(rental.id, {
          subscriptionCancelRequestedAt: rental.subscriptionCancelRequestedAt ?? now,
          subscriptionEndsAt: endsAt,
        });
        return res.json({ endsAt: endsAt.toISOString(), alreadyRequested: true });
      }

      const { endsAt, atPeriodEnd, update } = noticeSchedule(current, noticeEnd);

      try {
        await stripe.subscriptions.update(rental.stripeSubscriptionId, {
          ...update,
          metadata: { ...(update.metadata || {}), cancelRequestedBy: user.id, cancelRequestedAt: now.toISOString() },
        });
      } catch (stripeErr: unknown) {
        const code = (stripeErr as { code?: string }).code;
        const msg = stripeErr instanceof Error ? stripeErr.message : "";
        if (code === "resource_missing" || /canceled subscription/i.test(msg)) {
          return res.status(409).json({ message: ALREADY_ENDED });
        }
        throw stripeErr;
      }

      await storage.updateRental(rental.id, {
        subscriptionCancelRequestedAt: now,
        subscriptionEndsAt: endsAt,
      });

      await logAuditEvent({
        req,
        userId: user.id,
        actionType: "subscription_cancel_requested",
        entityType: "rental",
        entityId: rental.id,
        description: `Renter requested cancellation of subscription ${rental.stripeSubscriptionId}; billing ends ${endsAt.toISOString()} (${atPeriodEnd ? "period end" : `${CANCELLATION_NOTICE_DAYS}-day notice`})`,
        metadata: {
          stripeSubscriptionId: rental.stripeSubscriptionId,
          endsAt: endsAt.toISOString(),
          stripeCancelAt: update.cancel_at ?? null,
          noticeEnd: noticeEnd.toISOString(),
          mode: atPeriodEnd ? "cancel_at_period_end" : "cancel_at",
        },
        isAdminEntry: false,
      });

      // Acknowledge to renter, notify admin. Non-fatal if email fails.
      try {
        const [company, trailer] = await Promise.all([
          storage.getCompany(rental.companyId),
          storage.getTrailer(rental.trailerId),
        ]);
        await sendSubscriptionCancelRequestedEmails({
          rentalId: rental.id,
          renterEmail: company?.email ?? user.username,
          alsoTo: user.username,
          renterName: `${user.firstName} ${user.lastName}`.trim() || user.username,
          companyName: company?.name ?? user.username,
          ...trailerFields(trailer),
          monthlyRate: rental.monthlyRate,
          servicePlanMonthly: rental.servicePlanMonthly,
          endsAt,
        });
      } catch (emailErr) {
        console.error("[cancel-subscription] email failed:", emailErr);
      }

      return res.json({ endsAt: endsAt.toISOString() });
    } catch (err: unknown) {
      if (err instanceof RefusedError) return res.status(err.status).json({ message: err.message });
      console.error("Renter cancel subscription error:", err);
      return res.status(500).json({ message: "Could not process the cancellation request. Please try again or contact us." });
    }
  });

  // ── Stripe Payment Routes ────────────────────────────────────────────

  // Get Stripe publishable key (for frontend)
  app.get("/api/stripe/config", requireAuth, async (_req: Request, res: Response) => {
    try {
      const publishableKey = await getStripePublishableKey();
      return res.json({ publishableKey });
    } catch (err: unknown) {
      return res.status(503).json({ message: "Stripe not configured" });
    }
  });

  // Open the first payment: first month's rent, one-month deposit and the
  // first month of the Service Plan (Stripe Elements flow). finalizeDepositPayment
  // creates the monthly subscription once it succeeds, so the renewal consent
  // is collected here.
  const depositIntentSchema = z.object({
    rentalId: z.string(),
    // Explicit consent to automatic renewal (ROSCA / state auto-renewal laws).
    // The version pins the consent to the wording the renter actually saw.
    renewalConsent: z.literal(true, {
      errorMap: () => ({ message: "Please agree to the monthly renewal terms" }),
    }),
    renewalTermsVersion: z.string(),
  });

  const HOLD_OVER = `Your reservation has ended, so the rental can no longer be paid. Write to ${COMPANY.email} if you still want the trailer.`;

  app.post("/api/stripe/create-deposit-intent", requireRenter, async (req: Request, res: Response) => {
    try {
      const { rentalId, renewalTermsVersion } = depositIntentSchema.parse(req.body);
      if (renewalTermsVersion !== RENEWAL_TERMS_VERSION) {
        return res.status(400).json({ message: "Renewal terms changed; reload and review them" });
      }
      let rental = await storage.getRental(rentalId);
      if (!rental) return res.status(404).json({ message: "Rental not found" });

      const user = await storage.getUser(req.session.userId!);
      if (!user || user.companyId !== rental.companyId) {
        return res.status(403).json({ message: "Access denied" });
      }
      rental = await lapseIfDue(rental);
      if (rental.reserveLapsedAt || holdHasLapsed(rental)) return res.status(409).json({ message: HOLD_OVER });
      if (rental.depositPaid) {
        return res.status(400).json({ message: "The first payment has already been made" });
      }
      // Also on a rental an admin activated before it was paid.
      if (!owesFirstPayment(rental)) {
        return res.status(400).json({ message: "Rental is not awaiting payment" });
      }
      if (!rental.monthlyRate || rental.monthlyRate <= 0) {
        return res.status(400).json({ message: "Monthly rate not set on this rental. Contact admin." });
      }

      // Record consent before anything is created in Stripe, so a PaymentIntent
      // (and the subscription that follows it) can never exist without a
      // matching consent record. Re-consent on every intent creation is fine.
      // Conditional, like the write below: an admin may be changing or
      // cancelling this rental, and the renter must not pay the old amount.
      const CHANGED = "This rental was just changed. Go back to your dashboard to see the next step.";
      const consented = await storage.updateRentalIfCurrent(rental, {
        renewalConsentAt: new Date(),
        renewalTermsVersion: RENEWAL_TERMS_VERSION,
      });
      if (!consented) return res.status(409).json({ message: CHANGED });

      const stripe = await getUncachableStripeClient();
      // A reserve fee page open in another tab is closed; one just paid is counted.
      await closeReservePage(rental);
      rental = (await storage.getRental(rentalId)) ?? rental;
      const customerId = await stripeCustomerOf(stripe, rental, user);
      const trailer = await storage.getTrailer(rental.trailerId);
      const trailerLabel = formatUnitLabel(trailer);
      const payment = await openFirstPayment(stripe, rental, { customerId, trailerName: trailerLabel });

      if (payment.state === "processing") {
        return res.status(409).json({ message: "Your payment is processing. We will email you when it clears. Please do not pay again." });
      }
      if (payment.state === "succeeded") {
        // Paid earlier, but the rental was never activated (the webhook and
        // the return from the payment page both missed). Finish the job now.
        const result = await finalizeDepositPayment({
          rentalId,
          ...paymentFromIntent(payment.intent),
          triggeredBy: "client_callback",
          userId: user.id,
          ipAddress: req.ip,
        });
        return res.json({ alreadyPaid: true, outcome: result.outcome, status: result.status });
      }
      if (!(await storage.updateRentalIfCurrent(rental, { stripeDepositIntentId: payment.intent.id }))) {
        await closeIntent(stripe, payment.intent.id);
        return res.status(409).json({ message: CHANGED });
      }

      return res.json({
        clientSecret: payment.intent.client_secret,
        amount: payment.intent.amount,
        monthlyRate: rental.monthlyRate,
        servicePlanMonthly: servicePlanCents(rental),
        reserveFeeAmount: rental.reserveFeeAmount,
      });
    } catch (err: unknown) {
      // Surface the consent message itself so the payment page can show it
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message ?? "Invalid input" });
      console.error("PaymentIntent error:", err);
      // Stripe's own text can name the key or the account; it stays in the log.
      return res.status(500).json({ message: `The payment page could not be opened. Please try again, or write to ${COMPANY.email}.` });
    }
  });

  // Open the reserve fee: holds the trailer for a short time instead of the
  // whole first payment. No renewal consent: nothing recurring follows from it.
  app.post("/api/stripe/create-reserve-intent", requireRenter, async (req: Request, res: Response) => {
    try {
      const { rentalId } = z.object({
        rentalId: z.string(),
        feeConsent: z.literal(true, { errorMap: () => ({ message: "Please agree to the reserve fee terms" }) }),
      }).parse(req.body);
      const rental = await storage.getRental(rentalId);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      const user = await storage.getUser(req.session.userId!);
      if (!user || user.companyId !== rental.companyId) return res.status(403).json({ message: "Access denied" });
      if (!canReserve(rental)) return res.status(409).json({ message: "This trailer cannot be reserved now. Your dashboard shows the next step." });

      // Before anything can be paid: that they agreed the fee is kept, and to which wording.
      await storage.createAuditLog({
        userId: user.id, actionType: "reserve_fee_consent", entityType: "rental", entityId: rentalId,
        description: `Renter agreed that the reserve fee of ${formatCents(RESERVE_FEE_CENTS)} is not refunded, whether they cancel or do not pay the rest in time`,
        metadata: JSON.stringify({ termsVersion: AGREEMENT_TERMS_VERSION, reserveFee: RESERVE_FEE_CENTS, holdHours: RESERVE_HOLD_HOURS, clause: RESERVE_CLAUSE }),
        isAdminEntry: false, ipAddress: req.ip ?? null,
      });

      const stripe = await getUncachableStripeClient();
      // One of the two is paid, not both.
      if (await closeOpenFirstPayments(stripe, rental)) return res.status(409).json({ message: "Your first payment has already been made or is processing. Please do not pay again." });
      const customerId = await stripeCustomerOf(stripe, rental, user);
      const trailer = await storage.getTrailer(rental.trailerId);
      const payment = await openReserveFee(stripe, rental, { customerId, trailerName: formatUnitLabel(trailer) });
      if (payment.state === "processing") return res.status(409).json({ message: "Your payment is processing. We will email you when it clears. Please do not pay again." });
      if (payment.state === "succeeded") {
        const reserved = await recordReserveFee(rentalId, payment.intent.id, { userId: user.id, ipAddress: req.ip });
        return res.json({ alreadyPaid: true, outcome: reserved ? "reserved" : "refund", reservedUntil: reserved?.reservedUntil ?? null });
      }
      if (!(await storage.updateRentalIfCurrent(rental, { reserveIntentId: payment.intent.id }))) {
        await closeIntent(stripe, payment.intent.id);
        return res.status(409).json({ message: "This rental was just changed. Go back to your dashboard to see the next step." });
      }
      return res.json({ clientSecret: payment.intent.client_secret, amount: payment.intent.amount });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message ?? "Invalid input" });
      console.error("Reserve fee error:", err);
      return res.status(500).json({ message: `The payment page could not be opened. Please try again, or write to ${COMPANY.email}.` });
    }
  });

  // Confirm deposit after successful payment (client-side fallback after Stripe Elements confirms)
  app.post("/api/stripe/payment-succeeded", requireRenter, async (req: Request, res: Response) => {
    try {
      const { rentalId, paymentIntentId } = z.object({
        rentalId: z.string(),
        paymentIntentId: z.string(),
      }).parse(req.body);

      const rental = await storage.getRental(rentalId);
      if (!rental) return res.status(404).json({ message: "Rental not found" });

      const user = await storage.getUser(req.session.userId!);
      if (!user || user.companyId !== rental.companyId) {
        return res.status(403).json({ message: "Access denied" });
      }

      // Verify the payment with Stripe
      const stripe = await getUncachableStripeClient();
      const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
      if (intent.status !== "succeeded") {
        return res.status(400).json({ message: `Payment not yet completed (status: ${intent.status})` });
      }
      if (isReserveFeeFor(intent, rentalId)) {
        const reserved = await recordReserveFee(rentalId, intent.id, { userId: user.id, ipAddress: req.ip });
        return res.json({ success: !!reserved, reserved: true, reservedUntil: reserved?.reservedUntil ?? null });
      }
      if (!isFirstPaymentFor(intent, rentalId)) {
        return res.status(400).json({ message: "Payment intent does not match this rental" });
      }

      // Use shared finalize service (idempotent — safe to call even if webhook already ran)
      const result = await finalizeDepositPayment({
        rentalId,
        ...paymentFromIntent(intent),
        triggeredBy: "client_callback",
        userId: user.id,
        ipAddress: req.ip,
      });

      // The payment went through either way; the outcome says whether this
      // rental could take it (a cancelled one cannot, and is refunded by hand).
      const accepted = ["activated", "recorded", "already_paid"].includes(result.outcome);
      return res.json({ success: accepted, ...result });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input" });
      console.error("Payment succeeded handler error:", err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // Create monthly subscription checkout session
  const subscriptionSessionSchema = z.object({
    rentalId: z.string(),
    // Explicit consent to automatic renewal (ROSCA / state auto-renewal laws).
    // The version pins the consent to the wording the renter actually saw.
    renewalConsent: z.literal(true, {
      errorMap: () => ({ message: "Please agree to the monthly renewal terms" }),
    }),
    renewalTermsVersion: z.string(),
  });

  app.post("/api/stripe/create-subscription-session", requireRenter, async (req: Request, res: Response) => {
    try {
      const { rentalId, renewalTermsVersion } = subscriptionSessionSchema.parse(req.body);
      if (renewalTermsVersion !== RENEWAL_TERMS_VERSION) {
        return res.status(400).json({ message: "Renewal terms changed; reload and review them" });
      }
      const rental = await storage.getRental(rentalId);
      if (!rental) return res.status(404).json({ message: "Rental not found" });

      const user = await storage.getUser(req.session.userId!);
      if (!user || user.companyId !== rental.companyId) {
        return res.status(403).json({ message: "Access denied" });
      }
      if (!rental.depositPaid) {
        return res.status(400).json({ message: "The first payment must be made first" });
      }
      if (rental.status !== "active" && rental.status !== "active_in_use") {
        return res.status(400).json({ message: "This rental is not active" });
      }
      // Without it the first charge would be made today, inside the days already paid for.
      if (!rental.startDate) {
        return res.status(409).json({ message: "Monthly billing can be set up once you have picked up the trailer. Your first payment covers the first 30 days from pickup." });
      }
      const stripe = await getUncachableStripeClient();
      if (rental.stripeSubscriptionId) {
        // The row says billing exists; Stripe decides. A recorded subscription
        // that has already ended (its .deleted webhook was missed) is recorded
        // as ended here and billing can be set up again.
        let existingLive = true;
        let endedAt = new Date();
        try {
          const existing = await stripe.subscriptions.retrieve(rental.stripeSubscriptionId);
          existingLive = isLiveSubscription(existing);
          if (existing.ended_at) endedAt = new Date(existing.ended_at * 1000);
        } catch (stripeErr: unknown) {
          if ((stripeErr as { code?: string }).code !== "resource_missing") throw stripeErr;
          existingLive = false;
        }
        if (existingLive) {
          return res.status(400).json({ message: "Monthly billing is already set up for this rental" });
        }
        await markSubscriptionEnded(rental, { subscriptionId: rental.stripeSubscriptionId, endedAt, how: "found already ended in Stripe when the renter started billing again" });
      }

      // The consent (this moment, this terms version) travels in the Checkout
      // session's metadata and is written to the rental when the subscription
      // is attached (webhook or return call): a subscription never exists
      // without its consent record, and an abandoned Checkout leaves none.
      const consentAt = new Date();

      const trailer = await storage.getTrailer(rental.trailerId);
      const company = await storage.getCompany(rental.companyId);

      let customerId = rental.stripeCustomerId;
      if (!customerId) {
        const customer = await stripe.customers.create({
          email: user.username,
          name: company?.name ?? user.firstName + " " + user.lastName,
          metadata: { rentalId, companyId: rental.companyId, userId: user.id },
        });
        customerId = customer.id;
        await storage.updateRental(rentalId, { stripeCustomerId: customerId });
      }

      // Stripe, not the rental row, decides whether billing already exists: a
      // subscription whose webhook has not landed yet (the renter is back on
      // the dashboard seconds after paying) must not be created twice. If one
      // is live, attach it now and tell the dashboard to refresh.
      const live = await findLiveSubscriptionForRental(stripe, customerId, rentalId);
      if (live) {
        const fresh = (await storage.getRental(rentalId)) ?? rental;
        // A subscription without consent metadata (deposit-service or an
        // admin retry created it) is covered by the consent the renter just
        // gave in this request, not by a moment they never saw.
        await attachSubscriptionToRental({
          rental: fresh,
          subscriptionId: live.id,
          customerId,
          renewalTermsVersion: live.metadata?.renewalTermsVersion || RENEWAL_TERMS_VERSION,
          renewalConsentAt: live.metadata?.renewalConsentAt ? consentAtFromMetadata(live.metadata, live.created) : consentAt,
          source: "stripe_lookup",
        });
        return res.json({ alreadyActive: true });
      }
      // A Checkout page left open in another tab must not be completable once
      // this one exists.
      await expireOpenCheckoutSessions(stripe, customerId, rentalId);

      const trailerLabel = formatUnitLabel(trailer);
      const baseUrl = getBaseUrl(req);

      // Recurring price(s) on the fly: rent, plus the Service Plan when the rental carries one
      const lineItems = await monthlyPriceItems(stripe, rental, { idempotent: false, rentName: `Monthly rental: ${trailerLabel}` });

      // The first payment already covers the first 30 days: charge from then
      // on, or now when they have passed.
      const trial = checkoutTrial(rental.startDate);
      const firstCharge = trial.kind === "none"
        ? "The first monthly charge is made today."
        : `Your first payment covers the rental until then: the first monthly charge is on ${trial.firstChargeAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: COMPANY.timeZone })}.`;

      const session = await stripe.checkout.sessions.create({
        customer: customerId,
        payment_method_types: ["card"],
        mode: "subscription",
        line_items: lineItems,
        metadata: {
          rentalId,
          type: "subscription",
          renewalTermsVersion: RENEWAL_TERMS_VERSION,
          renewalConsentAt: consentAt.toISOString(),
        },
        // The subscription Checkout creates carries the same metadata as one
        // created by deposit-service, so webhooks and Stripe searches treat
        // both alike; checkout.session.completed attaches it to the rental.
        subscription_data: {
          ...(trial.kind === "until" ? { trial_end: Math.floor(trial.firstChargeAt.getTime() / 1000) } : {}),
          ...(trial.kind === "days" ? { trial_period_days: trial.days } : {}),
          metadata: {
            rentalId,
            type: "monthly_rental",
            renewalTermsVersion: RENEWAL_TERMS_VERSION,
            renewalConsentAt: consentAt.toISOString(),
          },
        },
        // Repeat the renewal terms next to Stripe's own pay button
        custom_text: { submit: { message: `${firstCharge} ${renewalSummary(rental.monthlyRate, servicePlanCents(rental))}` } },
        // session_id lets the dashboard attach the subscription on return,
        // before the webhook lands, so the setup box does not reappear.
        success_url: `${baseUrl}/dashboard?subscription=success&rentalId=${rentalId}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/dashboard?subscription=cancelled`,
      });

      return res.json({ url: session.url, sessionId: session.id });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error("Stripe subscription session error:", err);
      return res.status(500).json({ message: `Monthly billing could not be set up. Please try again, or write to ${COMPANY.email}.` });
    }
  });

  // Dashboard return from Checkout: attach the subscription synchronously so
  // the renter never sees "Set Up Monthly Billing" again while the webhook is
  // in flight (the client-side counterpart of checkout.session.completed, as
  // /api/stripe/payment-succeeded is for deposits). Idempotent with the webhook.
  app.post("/api/stripe/subscription-session-complete", requireRenter, async (req: Request, res: Response) => {
    try {
      const { sessionId } = z.object({ sessionId: z.string().min(1).max(200) }).parse(req.body);
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Not authenticated" });

      // One answer for "no such session", "not a billing session" and "not
      // your rental", so the endpoint cannot be used to probe session ids.
      const NOT_FOUND = "Checkout session not found";
      const stripe = await getUncachableStripeClient();
      let session: Stripe.Checkout.Session;
      try {
        session = await stripe.checkout.sessions.retrieve(sessionId);
      } catch (stripeErr: unknown) {
        if ((stripeErr as { code?: string }).code === "resource_missing") {
          return res.status(404).json({ message: NOT_FOUND });
        }
        throw stripeErr;
      }
      const rentalId = session.metadata?.rentalId;
      if (!rentalId || session.mode !== "subscription") {
        return res.status(404).json({ message: NOT_FOUND });
      }
      const rental = await storage.getRental(rentalId);
      if (!rental || user.companyId !== rental.companyId) {
        return res.status(404).json({ message: NOT_FOUND });
      }
      if (session.status !== "complete") {
        return res.json({ outcome: "not_complete", status: session.status });
      }
      const subId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id ?? null;
      if (!subId) return res.json({ outcome: "no_subscription" });

      const result = await attachSubscriptionToRental({
        rental,
        subscriptionId: subId,
        customerId: typeof session.customer === "string" ? session.customer : session.customer?.id ?? null,
        renewalTermsVersion: session.metadata?.renewalTermsVersion ?? null,
        renewalConsentAt: consentAtFromMetadata(session.metadata, session.created),
        source: "client_return",
        checkoutSessionId: session.id,
      });
      return res.json(result);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input" });
      console.error("subscription-session-complete error:", err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // Admin: record the first payment. Without `offline`, Stripe must confirm a
  // succeeded payment for this rental and this amount; otherwise nothing
  // changes. With `offline`, the admin records a check, wire or cash payment
  // and says why, and the renter's open card payment is closed first so the
  // same money cannot be taken twice.
  const confirmDepositSchema = z.object({
    rentalId: z.string(),
    paymentIntentId: z.string().trim().min(1).max(200).optional(),
    offline: z.object({
      method: z.string().trim().min(2, "Say how it was paid").max(60),
      reference: z.string().trim().max(120).optional(),
      reason: z.string().trim().min(3, "A reason is required").max(500),
    }).optional(),
  });

  app.post("/api/stripe/confirm-deposit", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { rentalId, paymentIntentId, offline } = confirmDepositSchema.parse(req.body);
      const rental = await storage.getRental(rentalId);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      if (rental.depositPaid) return res.status(409).json({ message: "The first payment is already recorded for this rental." });
      if (!["pending_payment", "active", "active_in_use"].includes(rental.status)) {
        return res.status(409).json({ message: `A payment cannot be recorded while the rental is ${rental.status.replace(/_/g, " ")}.` });
      }

      const by = { triggeredBy: "admin_manual" as const, userId: req.session.userId!, ipAddress: req.ip };
      const intentId = paymentIntentId ?? rental.stripeDepositIntentId;
      let intent: Stripe.PaymentIntent | null = null;

      if (offline) {
        // Null once the open card payment is closed, or if there was none.
        await closeReservePage(rental);
        intent = rental.stripeCustomerId || rental.stripeDepositIntentId
          ? await closeOpenFirstPayments(await getUncachableStripeClient(), rental)
          : null;
        if (!intent) {
          const result = await finalizeDepositPayment({
            rentalId,
            depositAmount: firstPaymentBreakdown(rental).depositCents,
            firstPaymentAmount: firstPaymentCents(rental),
            offline,
            ...by,
          });
          if (!["activated", "recorded"].includes(result.outcome)) {
            return res.status(409).json({ message: "The rental changed while the payment was being recorded. Reload and check it." });
          }
          return res.json({ ...result, rentalId });
        }
        if (intent.status === "succeeded") {
          return res.status(409).json({ message: "The renter has already paid by card in Stripe. Use \"Check Stripe for payment\" instead." });
        }
      } else {
        intent = intentId ? await findIntent(await getUncachableStripeClient(), intentId) : null;
      }

      if (!intent) {
        return res.status(409).json({
          message: intentId
            ? "Stripe has no payment with that id. The rental was not changed."
            : "The renter has not started a payment in Stripe. The rental was not changed.",
        });
      }
      if (intent.status !== "succeeded") {
        return res.status(409).json({ message: `Stripe has not received this payment (status: ${intent.status.replace(/_/g, " ")}). The rental was not changed.` });
      }
      if (!isFirstPaymentFor(intent, rentalId)) {
        return res.status(409).json({ message: "That Stripe payment is not the first payment for this rental. The rental was not changed." });
      }
      const problem = paymentProblem(rental, intent);
      if (problem) return res.status(409).json({ message: `The Stripe payment ${problem.why}. The rental was not changed.` });

      const result = await finalizeDepositPayment({ rentalId, ...paymentFromIntent(intent), ...by });
      if (!["activated", "recorded", "already_paid"].includes(result.outcome)) {
        return res.status(409).json({ message: "The rental changed while the payment was being recorded. Reload and check it." });
      }
      return res.json({ ...result, rentalId });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message ?? "Invalid input" });
      console.error("confirm-deposit error:", err);
      return res.status(500).json({ message: "Could not check this payment with Stripe. The rental was not changed." });
    }
  });

  // Get payment status for a rental (renter-facing)
  app.get("/api/rentals/:id/payment-status", requireRenter, async (req: Request, res: Response) => {
    try {
      const stored = await storage.getRental(req.params.id);
      if (!stored) return res.status(404).json({ message: "Rental not found" });
      const user = await storage.getUser(req.session.userId!);
      if (!user || user.companyId !== stored.companyId) {
        return res.status(403).json({ message: "Access denied" });
      }
      const rental = await lapseIfDue(stored);
      const trailer = await storage.getTrailer(rental.trailerId);
      return res.json({
        trailerLabel: formatUnitLabel(trailer),
        engineHoursIncluded: engineHoursIncluded(trailer),
        rentalId: rental.id,
        status: rental.status,
        depositPaid: rental.depositPaid,
        reserveFeeAmount: rental.reserveFeeAmount,
        reservePaidAt: rental.reservePaidAt,
        reservedUntil: rental.reservedUntil,
        reserveLapsedAt: rental.reserveLapsedAt,
        serverNow: new Date(), // the countdown does not trust the renter's clock
        stripeCustomerId: rental.stripeCustomerId,
        stripeSubscriptionId: rental.stripeSubscriptionId,
        monthlyRate: rental.monthlyRate,
        servicePlanMonthly: rental.servicePlanMonthly,
      });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // Get Stripe charges + invoices for a rental (renter or admin)
  app.get("/api/rentals/:id/invoices", requireAuth, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      if (user.role !== "admin" && user.companyId !== rental.companyId) {
        return res.status(403).json({ message: "Access denied" });
      }
      if (!rental.stripeCustomerId) {
        return res.json({ charges: [], invoices: [], nextBillingDate: null });
      }
      const stripe = await getUncachableStripeClient();
      // Fetch charges and invoices in parallel.
      // Subscription invoices are fetched by subscription ID (no `subscription` field
      // access needed — avoids Stripe SDK version type divergence).
      const [chargesResult, invoicesResult, subInvoicesResult] = await Promise.all([
        stripe.charges.list({ customer: rental.stripeCustomerId, limit: 50 }),
        stripe.invoices.list({ customer: rental.stripeCustomerId, limit: 50 }),
        rental.stripeSubscriptionId
          ? stripe.invoices.list({ subscription: rental.stripeSubscriptionId, limit: 50 })
          : Promise.resolve({ data: [] as Stripe.Invoice[] }),
      ]);

      // The next charge as Stripe has it. During the days covered by the first
      // payment that is the end of the trial. Null when billing stops first.
      let nextBillingDate: string | null = null;
      if (rental.stripeSubscriptionId) {
        try {
          const sub = await stripe.subscriptions.retrieve(rental.stripeSubscriptionId);
          const periodEnd = sub.items.data[0]?.current_period_end ?? null;
          const stopsFirst = sub.cancel_at_period_end || (sub.cancel_at !== null && periodEnd !== null && sub.cancel_at <= periodEnd);
          if (periodEnd && isLiveSubscription(sub) && !stopsFirst) nextBillingDate = new Date(periodEnd * 1000).toISOString();
        } catch (subErr) {
          console.warn(`[invoices] could not read subscription ${rental.stripeSubscriptionId}:`, subErr instanceof Error ? subErr.message : subErr);
        }
      }

      // Filter charges to those linked to this rental by metadata.
      // Cast list items to Stripe.Charge for proper metadata typing.
      const rentalCharges = (chargesResult.data as Stripe.Charge[]).filter((c) => {
        return (c.metadata ?? {})['rentalId'] === rental.id;
      });

      // Merge subscription invoices + one-off invoices tagged with rentalId metadata;
      // deduplicate by invoice ID in case of overlap.
      const metadataInvoices = (invoicesResult.data as Stripe.Invoice[]).filter(
        (inv) => (inv.metadata ?? {})['rentalId'] === rental.id,
      );
      const subscriptionInvoices = subInvoicesResult.data as Stripe.Invoice[];
      const seenIds = new Set<string>();
      const rentalInvoices: Stripe.Invoice[] = [];
      for (const inv of [...metadataInvoices, ...subscriptionInvoices]) {
        // The $0 invoice that opens a subscription charged nothing and is not shown.
        if (inv.total !== 0 && !seenIds.has(inv.id)) { seenIds.add(inv.id); rentalInvoices.push(inv); }
      }

      return res.json({
        nextBillingDate,
        charges: rentalCharges.map((c) => ({
          id: c.id,
          amount: c.amount,
          currency: c.currency,
          status: c.status,
          description: c.description,
          createdAt: new Date(c.created * 1000).toISOString(),
          receiptUrl: c.receipt_url,
          amountRefunded: c.amount_refunded,
          disputed: c.disputed,
        })),
        invoices: rentalInvoices.map((inv) => ({
          id: inv.id,
          amount: inv.status === "paid" ? inv.amount_paid : inv.amount_due,
          currency: inv.currency,
          status: inv.status,
          description: inv.lines?.data?.[0]?.description ?? "Monthly rental",
          createdAt: new Date(inv.created * 1000).toISOString(),
          invoiceUrl: inv.hosted_invoice_url,
          pdfUrl: inv.invoice_pdf,
        })),
      });
    } catch (err: unknown) {
      console.error("Invoice fetch error:", err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // The renter's way to pay an overdue invoice or change the card: Stripe's page
  // for it, asked for each time because its address expires.
  app.get("/api/rentals/:id/overdue-invoice", requireRenter, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      const user = await storage.getUser(req.session.userId!);
      if (!user || user.companyId !== rental.companyId) return res.status(403).json({ message: "Access denied" });
      if (!rental.overdueInvoiceId) return res.json({ settled: true });
      const stripe = await getUncachableStripeClient();
      // Paid a moment ago, and the webhook is still on its way.
      if (await clearIfSettled(stripe, rental)) return res.json({ settled: true });
      const { hosted_invoice_url: url } = await stripe.invoices.retrieve(rental.overdueInvoiceId);
      if (!url) return res.status(502).json({ message: `The payment page could not be opened. Please write to ${COMPANY.email}.` });
      return res.json({ url });
    } catch (err: unknown) {
      console.error("Overdue invoice error:", err);
      return res.status(500).json({ message: `The payment page could not be opened. Please try again, or write to ${COMPANY.email}.` });
    }
  });

  // GET /api/rentals/:id/info — rental + trailer details for renter (own company) or admin
  app.get("/api/rentals/:id/info", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      if (user.role !== "admin" && user.companyId !== rental.companyId) {
        return res.status(403).json({ message: "Access denied" });
      }
      const trailer = await storage.getTrailer(rental.trailerId);
      return res.json({
        rental: user.role === "admin" ? presentRental(rental) : presentRentalToRenter(rental),
        trailer: trailer ? {
          id: trailer.id,
          name: formatUnitLabel(trailer),
          vin: trailer.vin,
          type: trailer.type,
          make: trailer.make,
          year: trailer.year,
          engineHourRate: trailer.engineHourRate,
        } : null,
      });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Engine Hours Tracking ─────────────────────────────────────────────────
  const NO_ENGINE = "Only refrigerated trailers have engine hours.";

  // GET /api/rentals/:id/engine-hours — list entries (admin: any; renter: own company)
  app.get("/api/rentals/:id/engine-hours", requireAuth, async (req: Request, res: Response) => {
    try {
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      if (user.role !== "admin" && user.companyId !== rental.companyId) {
        return res.status(403).json({ message: "Access denied" });
      }
      const entries = await storage.getEngineHourEntries(req.params.id);
      return res.json(entries);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // POST /api/rentals/:id/engine-hours — renter submits a reading
  app.post("/api/rentals/:id/engine-hours", requireRenter, async (req: Request, res: Response) => {
    try {
      const { insertEngineHourEntrySchema } = await import("@shared/schema");
      const { currentReading, notes } = insertEngineHourEntrySchema
        .pick({ currentReading: true, notes: true })
        .parse(req.body);

      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      if (user.companyId !== rental.companyId) return res.status(403).json({ message: "Access denied" });

      // A reefer without a rate still takes readings: they plan its service and cost nothing.
      const trailer = await storage.getTrailer(rental.trailerId);
      if (!hasEngineHours(trailer)) return res.status(400).json({ message: NO_ENGINE });
      const rateAtTime = trailer?.engineHourRate || null;

      // Get previous reading and enforce monotonically increasing readings
      const prev = await storage.getLatestEngineHourEntry(req.params.id, rental.trailerSwappedAt);
      const previousReading = prev?.currentReading ?? null;
      if (currentReading > 100_000) {
        return res.status(400).json({ message: "Reading exceeds maximum allowed value (100,000 hrs)." });
      }
      if (previousReading != null && currentReading <= previousReading) {
        return res.status(400).json({
          message: `Reading must be greater than the previous reading (${previousReading} hrs). New reading: ${currentReading} hrs.`,
        });
      }
      if (previousReading != null && (currentReading - previousReading) > 1000) {
        return res.status(400).json({ message: `Jump of ${currentReading - previousReading} hours seems too large. Max 1,000 hours per submission. Contact admin if correct.` });
      }
      const hoursUsed = previousReading != null ? currentReading - previousReading : null;
      const calculatedCharge = (hoursUsed != null && rateAtTime != null) ? hoursUsed * rateAtTime : null;

      const entry = await storage.createEngineHourEntry({
        rentalId: req.params.id,
        currentReading,
        previousReading,
        hoursUsed,
        rateAtTime,
        calculatedCharge,
        entryType: "renter_submitted",
        enteredBy: user.id,
        notes: notes ?? null,
      });

      // Audit log
      await logAuditEvent({
        req,
        userId: user.id,
        actionType: "engine_hours_submitted",
        entityType: "rental",
        entityId: req.params.id,
        description: `Renter submitted engine hour reading: ${currentReading} hrs${hoursUsed != null ? ` (${hoursUsed} hrs used)` : ""}${calculatedCharge != null ? `, $${(calculatedCharge / 100).toFixed(2)} charge` : ""}`,
        isAdminEntry: false,
      });

      // Notify admin via email
      const { sendEngineHoursReceivedAdmin } = await import("./email-service");
      const company = await storage.getCompany(rental.companyId).catch(() => null);
      await sendEngineHoursReceivedAdmin({
        rentalId: req.params.id,
        companyName: company?.name ?? "Unknown Company",
        ...trailerFields(trailer),
        currentReading,
        hoursUsed,
        calculatedCharge,
      }).catch((e: unknown) => console.error("[email] engine hours notify failed:", e));

      return res.status(201).json(entry);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // POST /api/admin/rentals/:id/engine-hours/manual — admin manual entry
  app.post("/api/admin/rentals/:id/engine-hours/manual", requireAdmin, async (req: Request, res: Response) => {
    try {
      const schema = z.object({
        currentReading: z.number().int().min(0),
        notes: z.string().max(500).optional(),
      });
      const { currentReading, notes } = schema.parse(req.body);

      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });

      const trailer = await storage.getTrailer(rental.trailerId);
      if (!hasEngineHours(trailer)) return res.status(400).json({ message: NO_ENGINE });
      const rateAtTime = trailer?.engineHourRate || null;

      const prev = await storage.getLatestEngineHourEntry(req.params.id, rental.trailerSwappedAt);
      const previousReading = prev?.currentReading ?? null;
      if (currentReading > 100_000) {
        return res.status(400).json({ message: "Reading exceeds maximum allowed value (100,000 hrs)." });
      }
      if (previousReading != null && currentReading <= previousReading) {
        return res.status(400).json({
          message: `Reading must be greater than the previous reading (${previousReading} hrs). New reading: ${currentReading} hrs.`,
        });
      }
      const hoursUsed = previousReading != null ? currentReading - previousReading : null;
      const calculatedCharge = (hoursUsed != null && rateAtTime != null) ? hoursUsed * rateAtTime : null;

      const entry = await storage.createEngineHourEntry({
        rentalId: req.params.id,
        currentReading,
        previousReading,
        hoursUsed,
        rateAtTime,
        calculatedCharge,
        entryType: "admin_manual",
        enteredBy: req.session.userId!,
        notes: notes ?? null,
      });

      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "engine_hours_manual_entry",
        entityType: "rental",
        entityId: req.params.id,
        description: `Admin entered engine hours manually: ${currentReading} hrs${hoursUsed != null ? ` (${hoursUsed} hrs used)` : ""}${calculatedCharge != null ? `, $${(calculatedCharge / 100).toFixed(2)} charge` : ""}`,
        isAdminEntry: true,
      });

      return res.status(201).json(entry);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // POST /api/admin/rentals/:id/request-engine-hours — send email request to renter
  app.post("/api/admin/rentals/:id/request-engine-hours", requireAdmin, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });

      const company = await storage.getCompany(rental.companyId).catch(() => null);
      if (!company?.email) return res.status(400).json({ message: "Company email not on file" });

      const trailer = await storage.getTrailer(rental.trailerId);
      if (!hasEngineHours(trailer)) return res.status(400).json({ message: NO_ENGINE });

      const prev = await storage.getLatestEngineHourEntry(req.params.id, rental.trailerSwappedAt);

      const { sendEngineHoursRequest } = await import("./email-service");
      await sendEngineHoursRequest({
        rentalId: req.params.id,
        renterEmail: company.email,
        renterName: company.ownerName,
        companyName: company.name,
        ...trailerFields(trailer),
        previousReading: prev?.currentReading ?? null,
        billed: !!trailer?.engineHourRate,
      });

      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "engine_hours_requested",
        entityType: "rental",
        entityId: req.params.id,
        description: `Admin requested engine hour reading from ${company.name}`,
        isAdminEntry: true,
      });

      return res.json({ success: true });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // POST /api/admin/rentals/:rentalId/engine-hours/:entryId/bill — bill via Stripe
  app.post("/api/admin/rentals/:rentalId/engine-hours/:entryId/bill", requireAdmin, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRental(req.params.rentalId);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      if (!rental.stripeCustomerId) return res.status(400).json({ message: "No Stripe customer on file" });

      const entries = await storage.getEngineHourEntries(req.params.rentalId);
      const entry = entries.find((e) => e.id === req.params.entryId);
      if (!entry) return res.status(404).json({ message: "Entry not found" });
      if (!entry.calculatedCharge || entry.calculatedCharge <= 0) {
        return res.status(400).json({ message: "No billable amount on this entry" });
      }
      if (entry.stripeInvoiceItemId) {
        return res.status(400).json({ message: "This entry has already been billed" });
      }

      const trailer = await storage.getTrailer(rental.trailerId);
      const trailerLabel = trailer ? `${formatUnitLabel(trailer)}, VIN ${trailer.vin}` : "Trailer";
      const hoursLabel = entry.hoursUsed != null ? `${entry.hoursUsed} engine hrs` : "engine hours";

      const stripe = await getUncachableStripeClient();

      // Create a pending invoice item attached to the subscription so it is
      // collected on the customer's next billing cycle invoice (not billed immediately).
      const invoiceItemPayload: Parameters<typeof stripe.invoiceItems.create>[0] = {
        customer: rental.stripeCustomerId,
        amount: entry.calculatedCharge,
        currency: "usd",
        description: `Engine hour surcharge: ${hoursLabel} on ${trailerLabel}`,
        metadata: { rentalId: rental.id, engineHourEntryId: entry.id, type: "engine_hours" },
      };
      // If the rental has an active subscription, attach directly to that subscription
      // so Stripe picks it up on the next renewal invoice.
      if (rental.stripeSubscriptionId) {
        invoiceItemPayload.subscription = rental.stripeSubscriptionId;
      }
      const invoiceItem = await stripe.invoiceItems.create(invoiceItemPayload);

      // Save invoice item ID to mark as queued for billing
      await storage.updateEngineHourEntry(entry.id, { stripeInvoiceItemId: invoiceItem.id });

      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "engine_hours_billed",
        entityType: "rental",
        entityId: req.params.rentalId,
        description: `Engine hour surcharge of $${(entry.calculatedCharge / 100).toFixed(2)} added to next invoice (item ${invoiceItem.id})`,
        metadata: { invoiceItemId: invoiceItem.id, entryId: entry.id },
        isAdminEntry: true,
      });

      return res.json({ success: true, invoiceItemId: invoiceItem.id, queuedForNextInvoice: true });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: err instanceof Error ? err.message : "Failed to bill engine hours" });
    }
  });

  // ── QR Code Pickup / Return System ────────────────────────────────────────

  // POST /api/admin/rentals/:id/generate-pickup-qr
  app.post("/api/admin/rentals/:id/generate-pickup-qr", requireAdmin, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      let token = rental.pickupToken;
      if (!token) {
        token = randomBytes(24).toString("hex");
        await storage.updateRental(rental.id, { pickupToken: token });
      }
      const url = `${getBaseUrl(req)}/pickup/${token}`;
      return res.json({ token, url });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // POST /api/admin/rentals/:id/generate-return-qr
  app.post("/api/admin/rentals/:id/generate-return-qr", requireAdmin, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRental(req.params.id);
      if (!rental) return res.status(404).json({ message: "Rental not found" });
      let token = rental.returnToken;
      if (!token) {
        token = randomBytes(24).toString("hex");
        await storage.updateRental(rental.id, { returnToken: token });
      }
      const url = `${getBaseUrl(req)}/return/${token}`;
      return res.json({ token, url });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // GET /api/pickup/:token — returns rental info; requiresLogin flag if not authenticated
  app.get("/api/pickup/:token", async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRentalByPickupToken(req.params.token);
      if (!rental) return res.status(404).json({ message: "Invalid or expired pickup link" });
      const eligibleStatuses = ["active", "active_in_use"];
      if (!eligibleStatuses.includes(rental.status)) {
        return res.status(400).json({ message: "This rental is not currently eligible for pickup" });
      }
      const trailer = await storage.getTrailer(rental.trailerId);
      const company = rental.companyId ? await storage.getCompany(rental.companyId) : null;
      const user = await sessionUser(req, res);
      const isLoggedIn = !!user;
      const isAuthorized = !!user && canSeeCompany(user, rental.companyId);
      let existingPhotos: { id: string; url: string; label: string | null }[] = [];
      if (isAuthorized) {
        const photos = await checkinPhotosOfCurrentTrailer(rental);
        existingPhotos = photos.map(p => ({ id: p.id, url: fileLink("checkin", p.id), label: p.label }));
      }
      return res.json({
        rentalId: rental.id,
        alreadyConfirmed: !!rental.pickupConfirmedAt,
        confirmedAt: rental.pickupConfirmedAt,
        trailerVin: trailer?.vin ?? "Unknown",
        trailerName: formatUnitLabel(trailer),
        companyName: company?.name ?? "",
        startDate: rental.startDate,
        requiresLogin: !isLoggedIn,
        isAuthorized,
        existingPhotos,
      });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // POST /api/pickup/:token/photos — upload pre-inspection photos (requires auth)
  app.post("/api/pickup/:token/photos", requireAuth, upload.single("photo"), async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRentalByPickupToken(req.params.token);
      if (!rental) return res.status(404).json({ message: "Invalid pickup link" });
      const photoEligible = ["active", "active_in_use"];
      if (!photoEligible.includes(rental.status)) {
        return res.status(400).json({ message: "This rental is not currently eligible for pickup" });
      }
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Not authenticated" });
      if (user.role !== "admin" && user.companyId !== rental.companyId) {
        return res.status(403).json({ message: "You are not authorized for this rental" });
      }
      if (rental.pickupConfirmedAt) return res.status(400).json({ message: "Pickup already confirmed" });
      if (!req.file) return res.status(400).json({ message: "No photo provided" });
      if (!isCloudinaryConfigured()) {
        return res.status(503).json({ message: "Image storage is not configured. Ask admin to set up Cloudinary." });
      }
      const url = await uploadPrivateImage(req.file.buffer, `checkin/${rental.id}`);
      const label = typeof req.body.label === "string" ? req.body.label : null;
      const photo = await storage.createCheckinPhoto({
        rentalId: rental.id,
        url,
        label,
        uploadedBy: user.id,
      });
      return res.json({ id: photo.id, url: fileLink("checkin", photo.id), label: photo.label });
    } catch (err: unknown) {
      if (err instanceof FileRejectedError) return res.status(400).json({ message: err.message });
      console.error(err);
      return res.status(500).json({ message: "Upload failed" });
    }
  });

  // POST /api/pickup/:token/confirm — requires auth, verifies renter owns the rental
  app.post("/api/pickup/:token/confirm", requireAuth, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRentalByPickupToken(req.params.token);
      if (!rental) return res.status(404).json({ message: "Invalid or expired pickup link" });
      const confirmEligible = ["active", "active_in_use"];
      if (!confirmEligible.includes(rental.status)) {
        return res.status(400).json({ message: "This rental is not currently eligible for pickup" });
      }
      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Not authenticated" });
      if (user.role !== "admin" && user.companyId !== rental.companyId) {
        return res.status(403).json({ message: "You are not authorized for this rental" });
      }
      if (rental.pickupConfirmedAt) {
        return res.json({ success: true, alreadyConfirmed: true, confirmedAt: rental.pickupConfirmedAt });
      }
      const photos = await checkinPhotosOfCurrentTrailer(rental);
      if (photos.length < 2) {
        return res.status(400).json({ message: "At least 2 pre-inspection photos are required before confirming pickup" });
      }
      const now = new Date();
      const pickedUp = await storage.updateRentalIfCurrent(rental, { ...pickupChange(rental, now), pickupDate: now });
      if (!pickedUp) return res.status(409).json({ message: "This rental was just changed. Reload the page and check the trailer before you confirm." });
      await logAuditEvent({
        req,
        userId: user.id,
        actionType: "pickup_confirmed",
        entityType: "rental",
        entityId: rental.id,
        description: `Pickup confirmed via QR check-in with ${photos.length} pre-inspection photos${pickedUp.depositPaid ? "" : ". The first payment had not been received"}`,
        metadata: { method: "qr_scan", photoCount: photos.length, startDate: pickedUp.startDate, firstPaymentReceived: pickedUp.depositPaid },
        isAdminEntry: user.role === "admin",
      });
      const billing = await startBillingAtPickup(rental.id, { userId: user.id, isAdminEntry: user.role === "admin", ipAddress: req.ip });
      // Fire-and-forget. The renter's email carries the registration link too.
      const pickupTrailer = await storage.getTrailer(rental.trailerId);
      const pickupCompany = rental.companyId ? await storage.getCompany(rental.companyId) : null;
      if (pickupCompany) {
        const { sendPickupConfirmedEmails } = await import("./email-service");
        sendPickupConfirmedEmails({
          rentalId: rental.id,
          companyName: pickupCompany.name,
          renterEmail: pickupCompany.email,
          renterName: pickupCompany.ownerName,
          ...trailerFields(pickupTrailer),
          confirmedAt: now,
          monthlyRate: pickedUp.monthlyRate,
          servicePlanMonthly: pickedUp.servicePlanMonthly,
          billingActive: billing.started,
          firstChargeAt: billing.firstChargeAt,
          periodStarted: pickedUp.startDate?.getTime() === now.getTime(),
          registrationUrl: pickupTrailer?.registrationUrl ? `${getBaseUrl(req)}${fileLink("registration", pickupTrailer.id)}` : null,
        }).catch(console.error);
      }
      return res.json({ success: true, confirmedAt: now });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // GET /api/admin/rentals/:id/checkin-photos — admin view of pre-inspection photos
  app.get("/api/admin/rentals/:id/checkin-photos", requireAdmin, async (req: Request, res: Response) => {
    try {
      const photos = await storage.getCheckinPhotos(req.params.id);
      return res.json(photos.map(presentPhoto));
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // GET /api/return/:token — public
  app.get("/api/return/:token", async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRentalByReturnToken(req.params.token);
      if (!rental) return res.status(404).json({ message: "Invalid or expired return link" });
      const trailer = await storage.getTrailer(rental.trailerId);
      const company = rental.companyId ? await storage.getCompany(rental.companyId) : null;
      return res.json({
        rentalId: rental.id,
        alreadyConfirmed: !!rental.returnConfirmedAt,
        confirmedAt: rental.returnConfirmedAt,
        trailerVin: trailer?.vin ?? "Unknown",
        trailerName: formatUnitLabel(trailer),
        companyName: company?.name ?? "",
        startDate: rental.startDate,
        reportedAt: rental.returnReportedAt,
      });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // POST /api/return/:token/confirm: an admin confirms the return, which closes
  // the rental. A renter only reports it: the rental and its billing go on until
  // an admin has seen the trailer.
  app.post("/api/return/:token/confirm", requireAuth, async (req: Request, res: Response) => {
    try {
      const rental = await storage.getRentalByReturnToken(req.params.token);
      if (!rental) return res.status(404).json({ message: "Invalid or expired return link" });

      const user = await storage.getUser(req.session.userId!);
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      if (!canSeeCompany(user, rental.companyId)) {
        return res.status(403).json({ message: "You are not authorized for this rental" });
      }

      const isAdmin = user.role === "admin";
      const actor = { userId: user.id, isAdminEntry: isAdmin, ipAddress: req.ip };
      switch (returnScan(isAdmin, rental)) {
        case "already_confirmed":
          return res.json({ success: true, alreadyConfirmed: true, confirmedAt: rental.returnConfirmedAt });
        case "refused":
          return res.status(400).json({ message: "This rental has no trailer waiting to come back." });
        case "confirm":
          return res.json({ success: true, confirmedAt: (await confirmReturn(rental, actor)).returnConfirmedAt });
        default:
          return res.json({ success: true, reported: true, reportedAt: await reportReturn(rental, actor) });
      }
    } catch (err: unknown) {
      if (err instanceof RefusedError) return res.status(err.status).json({ message: err.message });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Job Listings ─────────────────────────────────────────────────────

  // GET /api/jobs — public list of active listings
  app.get("/api/jobs", async (req: Request, res: Response) => {
    try {
      const listings = await storage.listJobListings(true);
      return res.json(listings);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // GET /api/admin/jobs — admin list (all)
  app.get("/api/admin/jobs", requireAdmin, async (req: Request, res: Response) => {
    try {
      const listings = await storage.listJobListings(false);
      return res.json(listings);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // POST /api/admin/jobs — create listing
  app.post("/api/admin/jobs", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { insertJobListingSchema } = await import("@shared/schema");
      const data = insertJobListingSchema.parse(req.body);
      const listing = await storage.createJobListing(data);
      return res.status(201).json(listing);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // PATCH /api/admin/jobs/:id — update listing
  app.patch("/api/admin/jobs/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { insertJobListingSchema } = await import("@shared/schema");
      const data = insertJobListingSchema.partial().parse(req.body);
      const listing = await storage.updateJobListing(req.params.id, data);
      if (!listing) return res.status(404).json({ message: "Job listing not found" });
      return res.json(listing);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // DELETE /api/admin/jobs/:id — delete listing
  app.delete("/api/admin/jobs/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const existing = await storage.getJobListing(req.params.id);
      if (!existing) return res.status(404).json({ message: "Job listing not found" });
      await storage.deleteJobListing(req.params.id);
      return res.json({ success: true });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Driver Applications ──────────────────────────────────────────────

  // POST /api/driver-applications — public submit
  app.post("/api/driver-applications", async (req: Request, res: Response) => {
    try {
      const { insertDriverApplicationSchema } = await import("@shared/schema");
      const parsed = insertDriverApplicationSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Validation failed", errors: parsed.error.errors });
      // ageConfirmed is validated (must be true) and stored as a timestamp, not as the flag itself
      const { ageConfirmed: _ageConfirmed, ...data } = parsed.data;
      const app2 = await storage.createDriverApplication({
        ...data,
        ageConfirmedAt: new Date(),
        freightTypes: data.freightTypes ?? null,
        desiredPosition: data.desiredPosition ?? null,
        references: data.references ?? null,
        coverLetter: data.coverLetter ?? null,
        jobListingId: data.jobListingId ?? null,
        jobListingTitle: data.jobListingTitle ?? null,
      });
      await logAuditEvent({
        req,
        actionType: "driver_application_submitted",
        entityType: "driver_application",
        entityId: app2.id,
        description: `Driver application submitted by ${app2.fullName} (${app2.email})`,
      });

      // Fire-and-forget emails
      const { sendDriverApplicationConfirmation, sendDriverApplicationAdmin } = await import("./email-service");
      const emailPayload = {
        applicationId: app2.id,
        fullName: app2.fullName,
        email: app2.email,
        phone: app2.phone,
        cdlNumber: app2.cdlNumber ?? undefined,
        cdlClass: app2.cdlClass,
        cdlState: app2.cdlState,
        yearsExperience: app2.yearsExperience,
        desiredPosition: app2.desiredPosition,
        hasTwic: app2.hasTwic,
        hasHazmat: app2.hasHazmat,
        hasTanker: app2.hasTanker,
        coverLetter: app2.coverLetter,
        jobListingTitle: app2.jobListingTitle ?? undefined,
      };
      sendDriverApplicationConfirmation(emailPayload).catch(console.error);
      sendDriverApplicationAdmin(emailPayload).catch(console.error);
      return res.status(201).json({ success: true, id: app2.id });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // GET /api/admin/driver-applications — admin list
  app.get("/api/admin/driver-applications", requireAdmin, async (req: Request, res: Response) => {
    try {
      const status = typeof req.query.status === "string" ? req.query.status : undefined;
      const apps = await storage.listDriverApplications(status);
      return res.json(apps);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // GET /api/admin/driver-applications/:id — admin single
  app.get("/api/admin/driver-applications/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const app2 = await storage.getDriverApplication(req.params.id);
      if (!app2) return res.status(404).json({ message: "Application not found" });
      return res.json(app2);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // PATCH /api/admin/driver-applications/:id — admin update status/notes
  app.patch("/api/admin/driver-applications/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { status, adminNotes } = req.body as { status?: string; adminNotes?: string };
      const allowed = ["pending", "reviewed", "interview", "hired", "rejected"];
      if (status && !allowed.includes(status)) return res.status(400).json({ message: "Invalid status" });
      if (adminNotes !== undefined && adminNotes.length > 2000) return res.status(400).json({ message: "Admin notes too long (max 2000 chars)" });
      const updated = await storage.updateDriverApplication(req.params.id, { ...(status ? { status } : {}), ...(adminNotes !== undefined ? { adminNotes } : {}) });
      if (!updated) return res.status(404).json({ message: "Not found" });
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "driver_application_updated",
        entityType: "driver_application",
        entityId: req.params.id,
        description: `Driver application updated${status ? ` — status → ${status}` : ""}`,
        isAdminEntry: true,
      });
      return res.json(updated);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Contact Form ─────────────────────────────────────────────────────
  app.post("/api/contact", async (req: Request, res: Response) => {
    try {
      const data = insertContactSchema.parse(req.body);
      const contact = await storage.createContact(data);
      sendContactFormEmail(data).catch(() => {});
      await logAuditEvent({
        req,
        actionType: "contact_form_submitted",
        entityType: "contact",
        entityId: contact.id,
        description: `Contact form submitted by ${data.name} (${data.email}): ${data.subject}`,
      });
      return res.status(201).json({ id: contact.id });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input" });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/admin/contacts", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { status } = req.query as { status?: string };
      const list = await storage.listContacts(status);
      return res.json(list);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.patch("/api/admin/contacts/:id/status", requireAdmin, async (req: Request, res: Response) => {
    try {
      const { status } = req.body as { status: string };
      const allowed = ["new", "read", "replied"];
      if (!allowed.includes(status)) return res.status(400).json({ message: "Invalid status" });
      const updated = await storage.updateContactStatus(req.params.id, status);
      if (!updated) return res.status(404).json({ message: "Not found" });
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "contact_status_updated",
        entityType: "contact",
        entityId: req.params.id,
        description: `Contact status → ${status}`,
        isAdminEntry: true,
      });
      return res.json(updated);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Testimonials ──────────────────────────────────────────────────────
  app.get("/api/testimonials", async (_req: Request, res: Response) => {
    try {
      const list = await storage.listTestimonials(true);
      return res.json(list);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.get("/api/admin/testimonials", requireAdmin, async (_req: Request, res: Response) => {
    try {
      const list = await storage.listTestimonials(false);
      return res.json(list);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/admin/testimonials", requireAdmin, async (req: Request, res: Response) => {
    try {
      const data = insertTestimonialSchema.parse(req.body);
      const item = await storage.createTestimonial(data);
      await logAuditEvent({
        req, userId: req.session.userId!, actionType: "testimonial_created",
        entityType: "testimonial", entityId: item.id,
        description: `Testimonial created for ${data.customerName}`, isAdminEntry: true,
      });
      return res.status(201).json(item);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.patch("/api/admin/testimonials/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      const data = insertTestimonialSchema.partial().parse(req.body);
      const updated = await storage.updateTestimonial(req.params.id, data);
      if (!updated) return res.status(404).json({ message: "Not found" });
      await logAuditEvent({
        req, userId: req.session.userId!, actionType: "testimonial_updated",
        entityType: "testimonial", entityId: req.params.id,
        description: `Testimonial updated: ${Object.keys(data).join(", ")}`, isAdminEntry: true,
      });
      return res.json(updated);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.delete("/api/admin/testimonials/:id", requireAdmin, async (req: Request, res: Response) => {
    try {
      await storage.deleteTestimonial(req.params.id);
      await logAuditEvent({
        req, userId: req.session.userId!, actionType: "testimonial_deleted",
        entityType: "testimonial", entityId: req.params.id,
        description: `Testimonial deleted`, isAdminEntry: true,
      });
      return res.json({ ok: true });
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Site Content ──────────────────────────────────────────────────────
  app.get("/api/site-content", async (_req: Request, res: Response) => {
    try {
      const all = await storage.getAllSiteContent();
      const map: Record<string, string> = {};
      for (const item of all) {
        if (!isEditableContentKey(item.key)) continue; // the site's own records
        map[item.key] = item.value;
      }
      return res.json(map);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.patch("/api/admin/site-content", requireAdmin, async (req: Request, res: Response) => {
    try {
      const keys = Object.keys(req.body ?? {});
      if (!keys.length || !keys.every(isEditableContentKey)) return res.status(400).json({ message: "This content cannot be edited here." });
      const updates = z.record(z.string().max(10_000)).parse(req.body);
      const before: Record<string, string | null> = {};
      for (const [key, value] of Object.entries(updates)) {
        before[key] = (await storage.getSiteContent(key)) ?? null;
        await storage.setSiteContent(key, value);
      }
      await logAuditEvent({
        req,
        userId: req.session.userId!,
        actionType: "site_content_edited",
        entityType: "site_content",
        description: `Admin edited site text: ${keys.join(", ")}`,
        metadata: { before, after: updates },
        isAdminEntry: true,
      });
      return res.json({ ok: true });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Invalid input", errors: err.errors });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Password Reset ───────────────────────────────────────────────────
  // Whoever reads the mailbox gets the account. An admin's must therefore be at a
  // domain the business controls; the way back in for any other is
  // ADMIN_PASSWORD_RESET (server/seed-admin.ts), which needs the server.
  const mayResetByEmail = (user: User) => user.role !== "admin" || isAllowedAdminEmail(user.username);

  app.post("/api/auth/forgot-password", async (req: Request, res: Response) => {
    try {
      const { email } = z.object({ email: z.string().email() }).parse(req.body);
      const user = await storage.getUserByEmail(email);
      // Always respond 200 to avoid user enumeration
      const NEUTRAL = { message: "If that email is registered, you will receive a reset link." };
      if (!user || !user.isActive) return res.json(NEUTRAL);
      if (!mayResetByEmail(user)) {
        // Anybody can ask, as often as they like. One entry an hour says it.
        const hourAgo = Date.now() - 60 * 60 * 1000;
        if ((await storage.getAuditLogs("user", user.id)).some((l) => l.actionType === "admin_reset_refused" && l.createdAt.getTime() > hourAgo)) return res.json(NEUTRAL);
        const refused = `Password reset by email refused for the admin account ${user.username}: its address is not at ${ADMIN_DOMAINS_TEXT}`;
        console.error(`[security] ${refused}. See ADMIN_PASSWORD_RESET in .env.example.`);
        await logAuditEvent({ req, actionType: "admin_reset_refused", entityType: "user", entityId: user.id, description: refused, isAdminEntry: true });
        return res.json(NEUTRAL);
      }
      // Each link ends the one before. Counted over the hour a link works, so
      // whoever is refused has a working one in the mailbox already.
      if (!(await mayEmail(user.username, "password_reset", 2, 1))) return res.json(NEUTRAL);
      const token = randomBytes(32).toString("hex");
      const expiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
      await storage.updateUser(user.id, { passwordResetToken: token, passwordResetExpiry: expiry });
      sendPasswordResetEmail({ email: user.username, firstName: user.firstName, resetToken: token }).catch((e: unknown) =>
        console.error("[forgot-password] email error:", e)
      );
      return res.json(NEUTRAL);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: "Valid email required" });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  app.post("/api/auth/reset-password", async (req: Request, res: Response) => {
    try {
      const { token, password } = z.object({
        token: z.string().min(1),
        password: z.string().min(8, "Password must be at least 8 characters"),
      }).parse(req.body);
      const user = await storage.getUserByResetToken(token);
      if (!user || !user.isActive || !mayResetByEmail(user) || !user.passwordResetExpiry || new Date() > user.passwordResetExpiry) {
        return res.status(400).json({ message: "Reset link is invalid or has expired." });
      }
      const hashed = await bcrypt.hash(password, 10);
      await storage.updateUser(user.id, { password: hashed, passwordResetToken: null, passwordResetExpiry: null, emailVerifiedAt: user.emailVerifiedAt ?? new Date() });
      await endUserSessions(user.id);
      return res.json({ message: "Password updated successfully." });
    } catch (err: unknown) {
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message ?? "Invalid input" });
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  // ── Email Logs ────────────────────────────────────────────────────────
  app.get("/api/admin/email-logs", requireAdmin, async (req: Request, res: Response) => {
    try {
      const entityType = req.query.entityType as string | undefined;
      const entityId = req.query.entityId as string | undefined;
      const logs = await storage.getEmailLogs({ entityType, entityId, limit: 200 });
      return res.json(logs);
    } catch (err: unknown) {
      console.error(err);
      return res.status(500).json({ message: "Internal server error" });
    }
  });

  const httpServer = createServer(app);
  return httpServer;
}
