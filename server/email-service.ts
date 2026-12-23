import { Resend } from "resend";
import { eq, sql } from "drizzle-orm";
import { db } from "./db";
import { emailLogs, users, marketingSuppressions, type Trailer } from "@shared/schema";
import { COMPANY, YARD } from "@shared/constants";
import { invitePath } from "@shared/account-rules";
import { docLabel, docList, missingDocs, requiredDocs } from "@shared/documents";
import { CANCELLATION_NOTICE_DAYS, CANCELLATION_POLICY, FIRST_PERIOD_DAYS, FIRST_PERIOD_RULE, RENEWAL_TERMS_VERSION, renewalSummary, renewalTerms } from "@shared/renewal";
import { LATE_FEE_RULE, RESERVE_CREDIT_LABEL, RESERVE_RULE, SERVICE_PLAN, firstPaymentDueCents, firstPaymentLines, formatCents, refundRule, reserveCreditCents, servicePlanSummary, type PricedRental } from "@shared/pricing";
import type { RefundResult } from "./refunds";
import { formatUnitLabel } from "@shared/trailer-format";
import { renderLetter, type Block, type Letter, type Row } from "./email-letter";
import { makeUnsubscribeToken } from "./unsubscribe";

// EMAIL_FROM's domain must be verified in Resend first: Resend refuses to send
// from any other. "Name <address>" works too.
const FROM = process.env.EMAIL_FROM?.trim() || "noreply@getonprem.com";
// Unset: replies go to FROM. Many of these emails ask the renter to reply, so
// set this to a mailbox somebody reads.
const REPLY_TO = process.env.EMAIL_REPLY_TO?.trim() || undefined;
// These alerts carry applicants' phone, DOT and CDL numbers, so the last
// fallback must be a mailbox the business controls. deluxelogistics.com is not.
export const ADMIN_NOTICE_ADDRESS = process.env.ADMIN_NOTIFY_EMAIL?.trim() || process.env.ADMIN_EMAIL?.trim() || COMPANY.email;

/** Without a key every email is skipped and logged as skipped. */
export function emailConfigured(): boolean {
  return !!process.env.RESEND_API_KEY;
}

function getResend(): Resend {
  return new Resend(process.env.RESEND_API_KEY!);
}

async function logEmail(opts: {
  recipient: string;
  sender?: string;
  subject: string;
  template: string;
  entityType?: string;
  entityId?: string;
  status: "sent" | "failed" | "skipped";
  error?: string;
}): Promise<void> {
  try {
    await db.insert(emailLogs).values({
      recipient: opts.recipient,
      sender: opts.sender ?? null,
      subject: opts.subject,
      template: opts.template,
      entityType: opts.entityType ?? null,
      entityId: opts.entityId ?? null,
      status: opts.status,
      error: opts.error ?? null,
    });
  } catch {
    // Non-fatal: never let logging break email delivery
  }
}

// ── Tracked send wrapper — single gatekeeper for all email sends ──────────
// Logs every send as: sent, failed, or skipped (when Resend is unconfigured)
interface MailPayload {
  to: string | string[];
  from: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  headers?: Record<string, string>; // List-Unsubscribe etc.; only sendMarketing sets these
}

const MAX_EMAIL_RETRIES = 3;
const RETRY_DELAYS = [1000, 3000, 8000]; // ms: 1s, 3s, 8s
// Anything else Resend refuses (an unverified domain, a bad address) is
// refused again on every retry.
const RETRYABLE_ERRORS = ["rate_limit_exceeded", "application_error", "internal_server_error"];

async function sendTracked(
  msg: MailPayload,
  opts: { template: string; entityType?: string; entityId?: string }
): Promise<void> {
  const to = Array.isArray(msg.to) ? msg.to.join(", ") : msg.to;
  const sender = msg.from;
  const subject = msg.subject;

  if (!emailConfigured()) {
    console.log(`[email] Resend not configured — skipping ${opts.template}`);
    await logEmail({ recipient: to, sender, subject, template: opts.template, entityType: opts.entityType, entityId: opts.entityId, status: "skipped" });
    return;
  }

  const replyTo = msg.replyTo ?? REPLY_TO;
  let lastErr: unknown;
  for (let attempt = 0; attempt < MAX_EMAIL_RETRIES; attempt++) {
    try {
      const resend = getResend();
      // The SDK reports a refused send in `error`; it does not throw.
      const { error } = await resend.emails.send({
        from: msg.from,
        to: Array.isArray(msg.to) ? msg.to : [msg.to],
        subject: msg.subject,
        html: msg.html,
        ...(msg.text ? { text: msg.text } : {}),
        ...(replyTo ? { replyTo } : {}),
        ...(msg.headers ? { headers: msg.headers } : {}),
      });
      if (error) {
        lastErr = new Error(`Resend: ${error.message}`);
        if (!RETRYABLE_ERRORS.includes(error.name)) break;
        throw lastErr;
      }
      await logEmail({ recipient: to, sender, subject, template: opts.template, entityType: opts.entityType, entityId: opts.entityId, status: "sent" });
      return; // success
    } catch (err: unknown) {
      lastErr = err;
      if (attempt < MAX_EMAIL_RETRIES - 1) {
        console.warn(`[email] Attempt ${attempt + 1} failed for ${opts.template}, retrying in ${RETRY_DELAYS[attempt]}ms...`);
        await new Promise(r => setTimeout(r, RETRY_DELAYS[attempt]));
      }
    }
  }
  const errMsg = lastErr instanceof Error ? (lastErr as Error).message : String(lastErr);
  await logEmail({ recipient: to, sender, subject, template: opts.template, entityType: opts.entityType, entityId: opts.entityId, status: "failed", error: errMsg });
  throw lastErr;
}

// ── Marketing sends ──────────────────────────────────────────────────────────
// Nothing sends marketing today. This exists so any future campaign is
// compliant by construction: it refuses opted-out recipients, appends an
// unsubscribe link and the postal address, and sets the one-click
// List-Unsubscribe headers (RFC 2369 / RFC 8058). Transactional senders above
// and below deliberately do NOT go through here: they are service messages
// about an active rental or application and carry no unsubscribe link.
export interface MarketingEmail {
  to: string;
  subject: string;
  html: string;
  text?: string;
  template: string;
}

export async function sendMarketing(msg: MarketingEmail): Promise<void> {
  const to = msg.to.trim().toLowerCase();
  // The suppression table is the primary opt-out record (it outlives the user
  // row); users.marketing_opt_out_at is kept for the account view. Usernames
  // keep their typed case, so that lookup ignores case.
  const [suppressed] = await db.select({ email: marketingSuppressions.email }).from(marketingSuppressions).where(eq(marketingSuppressions.email, to));
  const [user] = suppressed
    ? [undefined]
    : await db.select({ optOut: users.marketingOptOutAt }).from(users).where(sql`lower(${users.username}) = ${to}`);
  if (suppressed || user?.optOut) {
    console.log(`[email] recipient opted out of marketing — skipping ${msg.template}`);
    logEmail({ recipient: to, sender: FROM, subject: msg.subject, template: msg.template, status: "skipped", error: "recipient opted out of marketing" });
    return;
  }

  const unsubscribeUrl = `${domain()}/unsubscribe/${makeUnsubscribeToken(to)}`;
  const html = `${msg.html}
<p style="color: #64748b; font-size: 12px; margin-top: 24px;">
  You are receiving this because you have an account with ${COMPANY.name}.
  <a href="${unsubscribeUrl}" style="color: #64748b;">Unsubscribe</a> from marketing email.<br/>
  ${COMPANY.name} &middot; Mailing address: ${COMPANY.fullAddress}
</p>`;
  const text = `${msg.text ?? ""}\n\nUnsubscribe from marketing email: ${unsubscribeUrl}\n${COMPANY.name}, mailing address: ${COMPANY.fullAddress}`;

  await sendTracked({
    to,
    from: FROM,
    subject: msg.subject,
    html,
    text,
    headers: {
      "List-Unsubscribe": `<mailto:${COMPANY.email}?subject=unsubscribe>, <${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  }, { template: msg.template });
}

// ── Shared pieces ───────────────────────────────────────────────────────────
// Every email below is a Letter (email-letter.ts): give it raw values, once.

interface SendMeta {
  template: string;
  entityType?: string;
  entityId?: string;
}

async function sendLetter(to: string | string[], subject: string, letter: Letter, meta: SendMeta): Promise<void> {
  await sendTracked({ to, from: FROM, subject, ...renderLetter(letter) }, meta);
}

/** A letter to an applicant or renter ends with where to write. */
async function sendToRenter(to: string | string[], subject: string, letter: Letter, meta: SendMeta): Promise<void> {
  await sendLetter(to, subject, { ...letter, after: [...(letter.after ?? []), `Questions? Write to ${COMPANY.email}.`] }, meta);
}

function domain(): string {
  return process.env.APP_URL?.replace(/\/$/, "") || "https://trailers.rentals";
}

/** The page that opens an invited account. */
export const inviteUrl = (role: string, token: string) => `${domain()}${invitePath(role, token)}`;
const dashboardUrl = () => `${domain()}/dashboard`;
const adminRentalUrl = (rentalId: string) => `${domain()}/admin/rentals/${rentalId}`;

/**
 * Rental emails go to the company's address, so an address an admin corrects
 * applies to all of them. What a person does while signed in is confirmed to
 * their own address as well, when that is a different one.
 */
function recipients(...emails: (string | null | undefined)[]): string[] {
  const seen = new Map<string, string>();
  for (const e of emails) if (e?.trim() && !seen.has(e.trim().toLowerCase())) seen.set(e.trim().toLowerCase(), e.trim());
  return Array.from(seen.values());
}

/** A trailer as emails name it. Spread trailerFields() into the data. */
export interface TrailerFields {
  /** Year, make, type and unit number: what the renter would look for in the yard. */
  trailerName: string;
  /** Decides the wording only. Never shown as it is. */
  trailerType: string | null;
  trailerVin: string;
}

export function trailerFields(trailer: Trailer | null | undefined): TrailerFields {
  return { trailerName: formatUnitLabel(trailer), trailerType: trailer?.type ?? null, trailerVin: trailer?.vin || "N/A" };
}

const trailerRows = (t: TrailerFields): Row[] => [["Trailer", t.trailerName], ["VIN", t.trailerVin]];

function rentRows(r: PricedRental & Pick<TrailerFields, "trailerType">): (Row | null)[] {
  return [
    ["Monthly rate", `${formatCents(r.monthlyRate)}/month`],
    r.servicePlanMonthly ? [SERVICE_PLAN.name, `${formatCents(r.servicePlanMonthly)}/month. ${servicePlanSummary(r.trailerType)}`] : null,
  ];
}

const firstPaymentRows = (r: PricedRental, totalLabel: string): Row[] => [
  ...firstPaymentLines(r).map((l): Row => [l.label, formatCents(l.cents)]),
  ...(reserveCreditCents(r) > 0 ? [[RESERVE_CREDIT_LABEL, `-${formatCents(reserveCreditCents(r))}`] as Row] : []),
  [totalLabel, formatCents(firstPaymentDueCents(r))],
];

/** What comes back, and the reserve option while it is still open. */
const beforePaying = (r: PricedRental): Block[] => [{ small: refundRule(r) }, ...(r.reserveFeeAmount == null ? [{ small: RESERVE_RULE }] : [])];

const DEPOSIT_HANDLED = "Your security deposit is handled as described in your rental agreement.";
const YARD_LINE = `${YARD.fullAddress}, ${YARD.landmark}. Yard hours: ${COMPANY.hours}.`;

// The server runs in UTC. Every date a person reads is the yard's.

/** A billing date as the renter's dashboard shows it. */
function billingDay(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: COMPANY.timeZone });
}

function yardDay(d: Date): string {
  return d.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: COMPANY.timeZone });
}

function yardTime(d: Date): string {
  return d.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: COMPANY.timeZone, timeZoneName: "short" });
}

// Renewal terms + cancellation policy, repeated in every billing email so an
// enrolled renter always has a retainable copy (ROSCA / state auto-renewal
// laws). The wording comes from shared/renewal.ts; only the layout lives here.
// `agreedVersion` is the one on the rental. The full wording is only the
// renter's copy when it is the wording they agreed to.
function renewalTermsBox(r: PricedRental, agreedVersion: string | null): Block {
  const current = agreedVersion === RENEWAL_TERMS_VERSION;
  const terms = current ? renewalTerms : renewalSummary;
  return {
    heading: "Automatic monthly billing",
    box: [
      terms(r.monthlyRate, r.servicePlanMonthly ?? 0),
      `Manage or cancel monthly billing in your dashboard: ${dashboardUrl()}.`
        + (agreedVersion ? ` ${current ? "Terms version" : "You agreed to terms version"} ${agreedVersion}.` : ""),
    ],
  };
}

// ── Applications ────────────────────────────────────────────────────────────

interface ApplicationData {
  id: string;
  renterToken?: string | null;
  companyName: string;
  ownerName: string;
  email: string;
  phone: string;
  dotNumber: string;
  mcNumber?: string | null;
  intendedUse: string;
}

/** A new application, with what both emails about it say. */
export interface NewApplicationData extends ApplicationData, TrailerFields {
  intendedUseDetails?: string | null;
  servicePlan: boolean;
  authorizedUser?: string | null;
  priceMonthly: number;
  /** Document types attached to the application and stored. */
  documents: string[];
  /** Attached, but could not be stored. */
  documentsFailed: string[];
  /** The applicant can already sign in. */
  hasAccount: boolean;
}

const applicationMeta = (template: string, id: string): SendMeta => ({ template, entityType: "rental_application", entityId: id });

export async function sendAdminApplicationAlert(app: NewApplicationData): Promise<void> {
  await sendLetter(ADMIN_NOTICE_ADDRESS, `[Application] ${app.companyName}, DOT ${app.dotNumber}`, {
    title: "New Rental Application",
    blocks: [
      { rows: [
        ["Company", app.companyName],
        ["Owner/Officer", app.ownerName],
        ["Authorized user", app.authorizedUser],
        ["Email", app.email],
        ["Phone", app.phone],
        ["DOT number", app.dotNumber],
        ["MC number", app.mcNumber || "Not provided"],
        ...trailerRows(app),
        ["List price", `${formatCents(app.priceMonthly)}/month`],
        [SERVICE_PLAN.name, app.servicePlan ? `Requested, ${formatCents(SERVICE_PLAN.monthlyCents)}/month` : "Not requested"],
        ["Intended use", app.intendedUse],
        ["Details", app.intendedUseDetails],
        ["Documents attached", app.documents.length ? app.documents.map(docLabel).join(", ") : "None"],
        ["Documents not saved", app.documentsFailed.map(docLabel).join(", ")],
      ] },
    ],
    button: { label: "Review Application", url: `${domain()}/admin/requests/${app.id}` },
    after: [{ small: "This link requires admin login." }],
  }, applicationMeta("admin_application_alert", app.id));
}

export async function sendRenterAcknowledgment(app: NewApplicationData): Promise<void> {
  const missing = missingDocs(app.documents, app);
  const required = requiredDocs(app);
  await sendToRenter(app.email, "Your Deluxe Logistics rental application has been received", {
    title: "Application Received",
    name: app.ownerName,
    blocks: [
      `We have received your rental application for the ${app.trailerName}.`,
      { rows: [
        ["Trailer", app.trailerName],
        ["List price", `${formatCents(app.priceMonthly)}/month`],
        app.servicePlan ? [SERVICE_PLAN.name, `Requested, ${formatCents(SERVICE_PLAN.monthlyCents)}/month. ${servicePlanSummary(app.trailerType)}`] : null,
        ["Documents received", app.documents.map(docLabel).join(", ")],
      ] },
      app.documentsFailed.length > 0 && `We could not save your ${docList(app.documentsFailed)}. You can upload ${app.documentsFailed.length > 1 ? "them" : "it"} from your dashboard after you are approved.`,
      { heading: "What happens next:", list: [
        "We review your application and DOT/MC information. We typically answer by email within 24 hours.",
        missing.length ? `Once you are approved we need your ${docList(missing)}. Having ${missing.length > 1 ? "them" : "it"} ready saves time.` : `We have your ${docList(required)}, so you do not need to upload ${required.length > 1 ? "them" : "it"} again.`,
        "After that you sign the rental agreement online and make your first payment. Nothing is charged before then.",
      ] },
    ],
    // One place to follow the application. A new account must confirm its email first.
    button: app.hasAccount
      ? { label: "Go to Your Dashboard", url: dashboardUrl() }
      : { label: "Create an Account to Follow Your Application", url: `${domain()}/signup` },
  }, applicationMeta("renter_acknowledgment", app.id));
}

export async function sendRejectionEmail(app: ApplicationData, reason?: string): Promise<void> {
  await sendToRenter(app.email, "Update on your Deluxe Logistics rental application", {
    title: "Application Update",
    name: app.ownerName,
    blocks: [
      "Thank you for your interest in renting from Deluxe Logistics. After reviewing your application, we are unable to proceed at this time.",
      !!reason && { heading: "Reason:", quote: reason },
      "You are welcome to apply again in the future.",
    ],
  }, applicationMeta("rejection_email", app.id));
}

export async function sendCOIRequest(app: ApplicationData): Promise<void> {
  await sendToRenter(app.email, "Action required: Certificate of Insurance for your rental application", {
    title: "Certificate of Insurance Required",
    name: app.ownerName,
    blocks: [
      `To finish reviewing your application, we need a Certificate of Insurance (COI) naming ${COMPANY.name} as an additional insured and certificate holder.`,
      { heading: "Certificate holder:", box: [`${COMPANY.name}\n${COMPANY.address}\n${COMPANY.city}, ${COMPANY.state} ${COMPANY.zip}`] },
      `Email the certificate to ${COMPANY.email}. Once we have it, we will finish our review and get back to you within 24 hours.`,
    ],
  }, applicationMeta("coi_request", app.id));
}

export async function sendMoreInfoRequest(app: ApplicationData, questions: string): Promise<void> {
  if (!app.renterToken) throw new Error("the application has no reply link, so the questions were not emailed");
  await sendToRenter(app.email, "Follow-up questions about your Deluxe Logistics rental application", {
    title: "Additional Information Needed",
    name: app.ownerName,
    blocks: [
      "Thank you for your rental application. We have a few follow-up questions:",
      { quote: questions },
      "Once we receive your response, we will complete the review and get back to you within 24 hours.",
    ],
    button: { label: "Submit Your Response", url: `${domain()}/applications/respond/${app.renterToken}` },
  }, applicationMeta("more_info_request", app.id));
}

/** `received`: document types already on file, so the renter is not asked for them again. */
export async function sendInviteEmail(
  email: string, ownerName: string, inviteToken: string,
  opts: {
    /** False: an admin made the account and there is no application yet. */
    approved?: boolean;
    applicationId?: string;
    received?: string[];
    /** The company's. With one, the certificate of authority is needed too. */
    mcNumber?: string | null;
    /** The approval closed a sign-up with this address that was never confirmed, password included. */
    replacesSignUp?: boolean;
    /** Omitted: 48 hours from now. */
    expiresAt?: Date;
  } = {},
): Promise<void> {
  const { approved = true } = opts;
  const required = requiredDocs(opts);
  const missing = approved ? missingDocs(opts.received ?? [], opts) : [];
  await sendToRenter(email, approved ? "Your Deluxe Logistics rental application is approved: create your account" : "Create your Deluxe Logistics account", {
    title: approved ? "Your Application Has Been Approved" : "Create Your Account",
    name: ownerName,
    blocks: [
      approved ? "Your rental application has been approved. Create your account to continue with your rental." : "Deluxe Logistics has invited you to create an account. With it you can apply for a trailer and follow your rental online.",
      !!opts.replacesSignUp && "An account was already created with this email address, but the address was never confirmed, so that account and its password no longer work. Use the button below to set your password.",
      { heading: "What to have ready:", list: ["A password for your account", "Your driver's license number", ...missing.map(docLabel)] },
      approved && missing.length === 0 && `We already have your ${docList(required)}. You do not need to upload ${required.length > 1 ? "them" : "it"} again.`,
      { strong: opts.expiresAt ? `This link expires ${yardTime(opts.expiresAt)}.` : "This link expires in 48 hours." },
    ],
    button: { label: "Create Your Account", url: inviteUrl("renter", inviteToken) },
  }, { template: "invite_email", ...(opts.applicationId ? { entityType: "rental_application", entityId: opts.applicationId } : {}) });
}

/** Approval, for a renter who already has an account. */
export async function sendApplicationApprovedEmail(email: string, ownerName: string, applicationId: string): Promise<void> {
  await sendToRenter(email, "Your Deluxe Logistics rental application is approved", {
    title: "Your Application Has Been Approved",
    name: ownerName,
    blocks: ["Your rental application has been approved. Sign in with your existing account to see the next step."],
    button: { label: "Go to Your Dashboard", url: dashboardUrl() },
  }, applicationMeta("application_approved", applicationId));
}

// ── Documents ───────────────────────────────────────────────────────────────

export interface DocumentsSubmittedData {
  companyId: string;
  companyName: string;
  renterEmail: string;
  alsoTo?: string;
  renterName: string;
  documents: Array<{ type: string; fileName: string }>;
  resubmission: boolean;
  /** The application whose page shows this company's documents. */
  applicationId?: string;
}

const documentRows = (docs: DocumentsSubmittedData["documents"]): Block => ({ rows: docs.map((d): Row => [docLabel(d.type), d.fileName]) });

export async function sendDocumentsSubmittedAdminEmail(data: DocumentsSubmittedData): Promise<void> {
  const did = data.resubmission ? "re-submitted" : "submitted";
  await sendLetter(ADMIN_NOTICE_ADDRESS, `[Documents] ${data.companyName} ${did} documents for review`, {
    title: data.resubmission ? "Documents Re-submitted" : "Documents Submitted for Review",
    blocks: [`${data.companyName} ${did} documents for review.`, documentRows(data.documents)],
    button: { label: "Review Documents", url: `${domain()}/admin/requests${data.applicationId ? `/${data.applicationId}` : ""}` },
  }, { template: "documents_submitted_admin", entityType: "company", entityId: data.companyId });
}

export async function sendDocumentsReceivedRenterEmail(data: DocumentsSubmittedData): Promise<void> {
  await sendToRenter(recipients(data.renterEmail, data.alsoTo), "We have received your documents", {
    title: "Documents Received",
    name: data.renterName,
    blocks: [
      "We have received your documents. We typically review them within 24 hours. The next email from us is your rental agreement to sign.",
      documentRows(data.documents),
      "If anything needs correcting, we will let you know and you can upload a new file from your dashboard.",
    ],
    button: { label: "Go to Your Dashboard", url: dashboardUrl() },
  }, { template: "documents_received_renter", entityType: "company", entityId: data.companyId });
}

// ── Agreement ───────────────────────────────────────────────────────────────

interface RentalEmail {
  rentalId: string;
  renterEmail: string;
  renterName: string;
}

const rentalMeta = (template: string, data: { rentalId: string }): SendMeta => ({ template, entityType: "rental", entityId: data.rentalId });
const signUrl = (rentalId: string) => `${domain()}/dashboard/sign-agreement/${rentalId}`;
const paymentUrl = (rentalId: string) => `${domain()}/dashboard/payment/${rentalId}`;

export interface AgreementRequestData extends RentalEmail, TrailerFields, PricedRental {
  companyName: string;
  /** The renter was sent or signed an earlier version that no longer applies. */
  updated?: boolean;
}

export async function sendAgreementRequestEmail(data: AgreementRequestData): Promise<void> {
  await sendToRenter(data.renterEmail, `Action required: sign your ${data.updated ? "updated " : ""}rental agreement for the ${data.trailerName}`, {
    title: data.updated ? "Your Updated Rental Agreement Is Ready to Sign" : "Your Rental Agreement Is Ready to Sign",
    name: data.renterName,
    blocks: [
      !!data.updated && { strong: "This is an updated agreement. It replaces the earlier version, which no longer applies." },
      `Your rental agreement for the ${data.trailerName} is ready for your electronic signature.`,
      { rows: [["Company", data.companyName], ...trailerRows(data), ...rentRows(data), ["Mileage", "Unlimited, no mileage fees"]] },
      "After signing, your first payment activates the rental:",
      { rows: firstPaymentRows(data, "Total due before pickup") },
      ...beforePaying(data),
      { heading: "What to have ready:", list: ["Your full legal name for the signature", `Your preferred pickup date and time at our yard: ${YARD_LINE}`] },
    ],
    button: { label: "Review and Sign Agreement", url: signUrl(data.rentalId) },
  }, rentalMeta("agreement_request", data));
}

export interface AgreementData extends RentalEmail, TrailerFields, PricedRental {
  companyName: string;
  /** The signed-in renter, when the company uses another address. */
  alsoTo?: string;
  signedAt: Date;
  signedByName: string;
  pickupDate?: Date;
  /** The renter signed changed terms for a rental that is already active, so there is no payment step. */
  amendment: boolean;
}

export async function sendAgreementSignedEmails(data: AgreementData): Promise<void> {
  const { amendment } = data;
  const summary: Block = { rows: [
    ["Company", data.companyName],
    ...trailerRows(data),
    ...rentRows(data),
    ["Signed by", data.signedByName],
    ["Date signed", yardDay(data.signedAt)],
    [amendment ? "Pickup" : "Requested pickup", data.pickupDate && yardTime(data.pickupDate)],
  ] };

  const total = formatCents(firstPaymentDueCents(data));
  await Promise.allSettled([
    sendToRenter(recipients(data.renterEmail, data.alsoTo), "Your Deluxe Logistics rental agreement is signed", {
      title: "Rental Agreement Signed",
      name: data.renterName,
      blocks: [
        "Thank you for signing your rental agreement. Here is a summary:",
        summary,
        ...(amendment
          ? ["Your rental carries on as before. The new terms replace the earlier agreement."]
          : [
              { strong: "Next step: make your first payment online to activate your rental." },
              { rows: firstPaymentRows(data, "Total due before pickup") },
              ...beforePaying(data),
            ]),
      ],
      button: amendment
        ? { label: "Go to Your Dashboard", url: dashboardUrl() }
        : { label: "Make Your First Payment", url: paymentUrl(data.rentalId) },
    }, rentalMeta("agreement_signed_renter", data)),
    sendLetter(ADMIN_NOTICE_ADDRESS, amendment ? `Updated agreement signed: ${data.companyName}` : `Agreement signed: ${data.companyName}, awaiting payment`, {
      title: amendment ? "Updated Agreement Signed" : "Agreement Signed",
      blocks: [
        amendment
          ? `${data.companyName} signed the updated agreement for their active rental. No action is needed.`
          : `${data.companyName} signed their rental agreement. They have been emailed a link to make their first payment of ${total}.`,
        summary,
        { rows: [["Renter email", data.renterEmail]] },
      ],
      button: { label: "View Rental in Admin", url: adminRentalUrl(data.rentalId) },
    }, rentalMeta("agreement_signed_admin", data)),
  ]);
}

/** An active rental's trailer, rate or Service Plan changed; the renter signs the new agreement. */
export async function sendAgreementChangeEmail(data: RentalEmail & TrailerFields & {
  monthlyRate: number;
  servicePlanMonthly: number;
  /** What the change does to billing, when it was just made. */
  billing?: { nextChargeAt: Date | null; prorated: boolean };
  /** Set while a higher price waits for this signature: what is billed until then. */
  waitsFrom: { monthlyRate: number; servicePlanMonthly: number } | null;
}): Promise<void> {
  const total = formatCents(data.monthlyRate + data.servicePlanMonthly);
  const current = data.waitsFrom && formatCents(data.waitsFrom.monthlyRate + data.waitsFrom.servicePlanMonthly);
  const next = data.billing?.nextChargeAt ? billingDay(data.billing.nextChargeAt) : null;
  await sendToRenter(data.renterEmail, "Action required: sign your updated rental agreement", {
    title: "Your Rental Agreement Has Changed",
    name: data.renterName,
    blocks: [
      "The terms of your active rental have changed. Please review and sign the updated agreement. Your rental carries on in the meantime.",
      current
        ? `Monthly billing changes from ${current} to ${total} with the first monthly bill after you sign. Until you sign, it stays at ${current}.`
        : `Monthly billing is ${total} from ${next ? `your next bill on ${next}` : "your next monthly bill"}.`
        + (data.billing?.prorated ? " That bill also includes a charge or credit for the rest of the current month." : ""),
      "If you did not expect this change, contact us before you sign.",
      { rows: [...trailerRows(data), ...rentRows(data)] },
    ],
    button: { label: "Review and Sign", url: signUrl(data.rentalId) },
  }, rentalMeta("agreement_change_request", data));
}

// ── First payment ───────────────────────────────────────────────────────────

export async function sendPaymentLinkEmail(data: RentalEmail & TrailerFields & PricedRental): Promise<void> {
  await sendToRenter(data.renterEmail, "Action required: make your first rental payment", {
    title: "Your First Payment",
    name: data.renterName,
    blocks: [
      `Your agreement for the ${data.trailerName} is signed. Your first payment activates the rental and is due before pickup.`,
      { rows: firstPaymentRows(data, "Total due before pickup") },
      ...beforePaying(data),
    ],
    button: { label: "Make Your First Payment", url: paymentUrl(data.rentalId) },
  }, rentalMeta("payment_link", data));
}

/** The reserve fee is in. */
export async function sendReservedEmails(data: RentalEmail & TrailerFields & PricedRental & { companyName: string; reservedUntil: Date }): Promise<void> {
  const fee = formatCents(data.reserveFeeAmount ?? 0);
  const until = yardTime(data.reservedUntil);
  await Promise.allSettled([
    sendToRenter(data.renterEmail, `Your trailer is reserved until ${until}`, {
      title: "Your Trailer Is Reserved",
      accent: "#22c55e",
      name: data.renterName,
      blocks: [
        `We received your reserve fee of ${fee}. The ${data.trailerName} is held for you until ${until}.`,
        { strong: "Pay the rest of your first payment by then to activate the rental." },
        { rows: firstPaymentRows(data, "Left to pay") },
        `If the rest is not paid by then, the hold ends, the rental is cancelled and the trailer is released. The ${fee} is not refunded.`,
        { small: refundRule(data) },
      ],
      button: { label: "Pay the Rest", url: paymentUrl(data.rentalId) },
    }, rentalMeta("trailer_reserved", data)),
    sendLetter(ADMIN_NOTICE_ADDRESS, `[Reserved] ${data.companyName}: ${data.trailerName} until ${until}`, {
      title: "Trailer Reserved",
      blocks: [
        `The renter paid the ${fee} reserve fee. If the rest is not paid by ${until}, the rental is cancelled by itself, the trailer is released and the fee is kept. You can extend the hold on the rental page.`,
        { rows: [["Company", data.companyName], ...trailerRows(data), ...firstPaymentRows(data, "Left to pay")] },
      ],
      button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
    }, rentalMeta("admin_trailer_reserved", data)),
  ]);
}

type HoldEmail = RentalEmail & TrailerFields & PricedRental & { reservedUntil: Date };
const HOLD_ENDS = "the hold ends, the rental is cancelled and the trailer is released. The reserve fee is not refunded.";

/** The hold is about to end (RESERVE_REMINDER_HOURS). */
export async function sendHoldReminderEmail(data: HoldEmail): Promise<void> {
  const until = yardTime(data.reservedUntil);
  await sendToRenter(data.renterEmail, `Reminder: your trailer is held until ${until}`, {
    title: "Your Reservation Ends Soon",
    accent: "#f59e0b",
    name: data.renterName,
    blocks: [
      `The ${data.trailerName} is held for you until ${until}.`,
      { strong: "Pay the rest of your first payment by then to keep it." },
      { rows: firstPaymentRows(data, "Left to pay") },
      `If the rest is not paid by then, ${HOLD_ENDS}`,
    ],
    button: { label: "Pay the Rest", url: paymentUrl(data.rentalId) },
  }, rentalMeta("reserve_reminder", data));
}

/** An admin gave the renter more time. */
export async function sendHoldExtendedEmail(data: HoldEmail): Promise<void> {
  const until = yardTime(data.reservedUntil);
  await sendToRenter(data.renterEmail, `Your trailer is now reserved until ${until}`, {
    title: "Your Reservation Was Extended",
    accent: "#22c55e",
    name: data.renterName,
    blocks: [
      `We hold the ${data.trailerName} for you until ${until}.`,
      { rows: firstPaymentRows(data, "Left to pay") },
      `If the rest is not paid by then, ${HOLD_ENDS}`,
    ],
    button: { label: "Pay the Rest", url: paymentUrl(data.rentalId) },
  }, rentalMeta("reserve_extended", data));
}

/** The hold ran out, which cancelled the rental. */
export async function sendHoldLapsedEmails(data: RentalEmail & TrailerFields & { companyName: string; reserveFeeAmount: number; reservedUntil: Date }): Promise<void> {
  const until = yardTime(data.reservedUntil), fee = formatCents(data.reserveFeeAmount);
  await Promise.allSettled([
    sendToRenter(data.renterEmail, `Your reservation of the ${data.trailerName} has ended`, {
      title: "Your Reservation Has Ended",
      name: data.renterName,
      blocks: [
        `The ${data.trailerName} was held for you until ${until}. The rest of your first payment was not made by then, so the rental is cancelled and the trailer is released.`,
        `The ${fee} reserve fee was the charge for holding the trailer and is not refunded. You owe nothing else for this rental.`,
        `If you still want a trailer, write to us at ${COMPANY.email}.`,
      ],
    }, rentalMeta("reserve_lapsed", data)),
    sendLetter(ADMIN_NOTICE_ADDRESS, `[Reservation ended] ${data.companyName}: ${data.trailerName} released`, {
      title: "Reservation Ended Unpaid",
      blocks: [
        `The rest of the first payment was not made by ${until}. The rental is cancelled, the trailer is free again and the ${fee} reserve fee is kept. No action is needed.`,
        { rows: [["Company", data.companyName], ...trailerRows(data)] },
      ],
      button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
    }, rentalMeta("admin_reserve_lapsed", data)),
  ]);
}

export async function sendDepositReceivedAdminEmail(data: TrailerFields & PricedRental & {
  rentalId: string;
  companyName: string;
  paymentIntentId?: string;
  offlineMethod?: string; // how it was paid when an admin recorded it outside Stripe
  pickedUp: boolean; // the renter had the trailer before the payment came in
  nextChargeAt: Date | null; // the first monthly charge, once billing is set up
}): Promise<void> {
  await sendLetter(ADMIN_NOTICE_ADDRESS, `[First payment] ${data.companyName}: ${data.trailerName} ${data.pickedUp ? "paid, already picked up" : "paid, awaiting pickup"}`, {
    title: "First Payment Received",
    accent: "#22c55e",
    blocks: [
      data.pickedUp
        ? `The first payment is in. The rental had already started, so its 30 days count from then.${data.nextChargeAt ? ` The first monthly charge is on ${billingDay(data.nextChargeAt)}.` : ""}`
        : "The first payment is in and the rental is waiting for pickup. Its 30 days start when the pickup is confirmed.",
      { rows: [
        ["Company", data.companyName],
        ...trailerRows(data),
        ...rentRows(data),
        ...firstPaymentRows(data, data.reserveFeeAmount ? "Received now" : "Total received"),
        ["Paid by", data.offlineMethod && `${data.offlineMethod} (recorded by an admin)`],
        ["Stripe payment", data.paymentIntentId],
      ] },
    ],
    button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
  }, rentalMeta("admin_deposit_notification", data));
}

export interface DepositConfirmedData extends RentalEmail, TrailerFields, PricedRental {
  companyName: string;
  // Monthly billing exists in Stripe already: the trailer was picked up before the payment came in.
  subscriptionStarted: boolean;
  // The renter agreed to monthly billing with this payment. It starts at pickup.
  renewalAgreed: boolean;
  pickedUp: boolean;
  renewalTermsVersion: string | null;
  nextChargeAt: Date | null; // end of the days the first payment covers; null when they have passed
  pickupDate: Date | null; // the time the renter asked for when signing
}

export async function sendDepositConfirmedEmail(data: DepositConfirmedData): Promise<void> {
  const total = formatCents(data.monthlyRate + (data.servicePlanMonthly ?? 0));
  const next = data.nextChargeAt ? billingDay(data.nextChargeAt) : null;
  const covered = next ? `Your first payment covers the rental until ${next}.` : "The days covered by your first payment have passed.";
  const billingLine = !data.pickedUp
    ? `${FIRST_PERIOD_RULE} ${data.renewalAgreed
        ? `It is ${total} and repeats on the same day each month.`
        : "Set it up from your dashboard once you have picked up the trailer."}`
    : data.subscriptionStarted
    ? next
      ? `Your first monthly charge of ${total} is on ${next}, then on the same day each month.`
      : `Monthly billing of ${total} has started and repeats on the same day each month.`
    : `Monthly billing is not set up yet: start it from your dashboard. ${covered}`;

  await sendToRenter(data.renterEmail, data.pickedUp ? `First payment received: ${data.trailerName}` : `Paid, awaiting pickup: ${data.trailerName}`, {
    title: data.pickedUp ? "We Received Your First Payment" : "Your Trailer Is Ready for Pickup",
    accent: "#22c55e",
    name: data.renterName,
    blocks: [
      data.pickedUp ? "We received the first payment for your rental." : "We received your first payment. The next step is to pick up your trailer.",
      { rows: [["Company", data.companyName], ...trailerRows(data), ...rentRows(data), ...firstPaymentRows(data, data.reserveFeeAmount ? "Paid now" : "Total paid")] },
      { small: refundRule(data) },
      !data.pickedUp && { rows: [["Pickup yard", `${YARD.fullAddress}, ${YARD.landmark}`], ["Yard hours", COMPANY.hours], ["Pickup time you asked for", data.pickupDate && yardTime(data.pickupDate)]] },
      { heading: "What is next:", list: [...(data.pickedUp ? [] : [`Confirm your pickup time with us at ${COMPANY.email}.`]), billingLine] },
    ],
    button: { label: "Go to Your Dashboard", url: dashboardUrl() },
    after: [data.renewalAgreed || data.subscriptionStarted
      ? renewalTermsBox(data, data.renewalTermsVersion)
      : "The terms of monthly billing are shown, and agreed to, when you set it up from your dashboard."],
  }, rentalMeta("deposit_confirmed", data));
}

// ── Monthly billing ─────────────────────────────────────────────────────────

// Sent from the checkout.session.completed webhook once the subscription the
// renter set up from the dashboard exists. Acknowledgment the renter keeps:
// the renewal terms they agreed to, the cancellation policy, dashboard link.
export interface SubscriptionStartedData extends RentalEmail, TrailerFields, PricedRental {
  companyName: string;
  renewalTermsVersion: string | null;
  firstChargeAt: Date | null; // null when billing started with a charge today
}

export async function sendSubscriptionStartedEmail(data: SubscriptionStartedData): Promise<void> {
  const total = formatCents(data.monthlyRate + (data.servicePlanMonthly ?? 0));
  await sendToRenter(data.renterEmail, `Monthly billing started: ${data.trailerName}`, {
    title: "Monthly Billing Started",
    name: data.renterName,
    blocks: [
      `Monthly billing for your trailer rental is now set up. This email is your copy of the terms you agreed to.${data.renewalTermsVersion ? ` You agreed to terms version ${data.renewalTermsVersion}.` : ""}`,
      { strong: data.firstChargeAt
        ? `Your first monthly charge of ${total} is on ${billingDay(data.firstChargeAt)}. Your first payment covers the rental until then.`
        : `Your first monthly charge of ${total} is made today, then on the same day each month.` },
      { rows: [["Company", data.companyName], ...trailerRows(data), ...rentRows(data)] },
    ],
    button: { label: "Go to Your Dashboard", url: dashboardUrl() },
    after: [renewalTermsBox(data, data.renewalTermsVersion)],
  }, rentalMeta("subscription_started", data));
}

export interface MonthlyInvoiceEmailData extends RentalEmail, TrailerFields, PricedRental {
  companyName: string;
  amount: number; // cents
  invoiceUrl: string | null;
  billingPeriod: string; // e.g. "May 2026"
  renewalTermsVersion: string | null;
}

export async function sendMonthlyInvoiceEmail(data: MonthlyInvoiceEmailData): Promise<void> {
  await sendToRenter(data.renterEmail, `Invoice for ${data.billingPeriod}: ${data.trailerName}`, {
    title: "Monthly Invoice",
    accent: "#f59e0b",
    name: data.renterName,
    blocks: [
      `Your monthly rental invoice for ${data.billingPeriod} is ready. Your card on file will be charged automatically, so there is nothing you need to do.`,
      { rows: [["Company", data.companyName], ...trailerRows(data), ["Amount", formatCents(data.amount)]] },
    ],
    button: data.invoiceUrl ? { label: "View Invoice", url: data.invoiceUrl } : { label: "Go to Your Dashboard", url: dashboardUrl() },
    after: [renewalTermsBox(data, data.renewalTermsVersion)],
  }, rentalMeta("monthly_invoice", data));
}

interface PaymentFailedData extends TrailerFields {
  rentalId: string;
  companyName: string;
  amount: number; // cents still owed
  /** Monthly rent, charged to the card on file. Otherwise an invoice the renter pays from its email. */
  monthly: boolean;
  payUrl: string | null; // Stripe's page for this invoice
  retryAt: Date | null; // null when Stripe will not try the card again
}

/** Sent once per failed try. */
export async function sendPaymentFailedEmail(data: PaymentFailedData & RentalEmail): Promise<void> {
  const amount = formatCents(data.amount);
  await sendToRenter(data.renterEmail, `Action required: your ${data.monthly ? "monthly payment" : "invoice"} of ${amount} was not paid`, {
    title: data.monthly ? "Your Monthly Payment Did Not Go Through" : "Your Invoice Is Overdue",
    accent: "#b91c1c",
    name: data.renterName,
    blocks: [
      data.monthly
        ? `We could not charge your card for this month's rental of the ${data.trailerName}. Please pay now with the same card or a new one. A new card is also used for the following months.`
        : `An invoice for your rental of the ${data.trailerName} is past its due date.`,
      { rows: [["Company", data.companyName], ...trailerRows(data), ["Amount due", amount]] },
      !!data.retryAt && `If you do not pay before then, we will try your card again on ${billingDay(data.retryAt)}.`,
      LATE_FEE_RULE,
    ],
    button: data.payUrl ? { label: data.monthly ? "Update Card and Pay" : "Pay Now", url: data.payUrl } : { label: "Go to Your Dashboard", url: dashboardUrl() },
    after: [{ small: "If you have already paid, you can ignore this email." }],
  }, rentalMeta("payment_failed", data));
}

export async function sendPaymentOverdueAdminEmail(data: PaymentFailedData & { attempt: number }): Promise<void> {
  const amount = formatCents(data.amount);
  await sendLetter(ADMIN_NOTICE_ADDRESS, `[Overdue] ${data.companyName}: ${amount} not paid, ${data.trailerName}`, {
    title: "Payment Overdue",
    accent: "#b91c1c",
    blocks: [
      `${data.monthly ? "The monthly payment" : "An invoice"} for this rental was not paid. The renter has been emailed a link to pay it.`,
      { rows: [
        ["Company", data.companyName],
        ...trailerRows(data),
        ["Amount due", amount],
        ["Attempt", data.monthly ? String(data.attempt) : null],
        ["Next attempt", data.retryAt ? billingDay(data.retryAt) : "None: Stripe will not try again by itself"],
      ] },
      "The rental is marked as overdue until the invoice is paid, or voided in Stripe.",
    ],
    button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
  }, rentalMeta("admin_payment_overdue", data));
}

export interface SubscriptionCancelRequestedData extends RentalEmail, TrailerFields, PricedRental {
  /** The signed-in renter, when the company uses another address. */
  alsoTo?: string;
  companyName: string;
  endsAt: Date; // later of the Stripe period end and 30 days from the request
}

export async function sendSubscriptionCancelRequestedEmails(data: SubscriptionCancelRequestedData): Promise<void> {
  const end = billingDay(data.endsAt);
  const summary: Block = { rows: [["Company", data.companyName], ...trailerRows(data), ...rentRows(data), ["Billing ends", end]] };
  await Promise.allSettled([
    sendToRenter(recipients(data.renterEmail, data.alsoTo), `Cancellation received: billing ends ${end}`, {
      title: "Cancellation Received",
      accent: "#f59e0b",
      name: data.renterName,
      blocks: [
        `We received your request to stop monthly billing. Your request is binding and your subscription is now set to end on ${end}, the later of the end of the current billing month and 30 days from your request.`,
        summary,
        { heading: "What this means:", list: [
          `Monthly rent stops after ${end}. A monthly renewal that falls before that date is billed in full; nothing is charged after it.`,
          `The trailer must be returned by ${end} under your rental agreement, to our yard: ${YARD_LINE}`,
          "Amounts owed under the agreement, such as late fees or damage, may still apply.",
          DEPOSIT_HANDLED,
        ] },
        CANCELLATION_POLICY,
      ],
      button: { label: "Go to Your Dashboard", url: dashboardUrl() },
    }, rentalMeta("subscription_cancel_requested", data)),
    sendLetter(ADMIN_NOTICE_ADDRESS, `[Cancellation] ${data.companyName}: ${data.trailerName}, billing ends ${end}`, {
      title: "Renter Requested Cancellation",
      accent: "#f59e0b",
      blocks: [
        "A renter has asked to stop monthly billing. The Stripe subscription is set to cancel on the date below (the later of the period end and 30 days from the request); the rental stays active until you confirm the trailer is back.",
        { rows: [["Renter", `${data.renterName} (${recipients(data.renterEmail, data.alsoTo).join(", ")})`]] },
        summary,
        `Arrange the return for ${end} and refund the security deposit (the deposit only, not the first month's rent) after inspection.`,
      ],
      button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
    }, rentalMeta("admin_subscription_cancel_requested", data)),
  ]);
}

// ── Alerts to the admin about a rental's money ──────────────────────────────

export async function sendSubscriptionBlockedNoConsentAdminEmail(data: TrailerFields & PricedRental & { rentalId: string; companyName: string }): Promise<void> {
  await sendLetter(ADMIN_NOTICE_ADDRESS, `[Action] ${data.companyName}: first payment in, no renewal consent, subscription not started`, {
    title: "Subscription Not Started: No Renewal Consent",
    accent: "#f59e0b",
    blocks: [
      "The first payment for this rental was recorded, but the rental has no recorded consent to automatic monthly renewal, so no Stripe subscription will be created by itself.",
      "The renter can start monthly billing from their dashboard once the trailer is picked up (that path records consent first). Do not create the subscription by hand until consent is on file.",
      { rows: [["Company", data.companyName], ...trailerRows(data), ...rentRows(data)] },
    ],
    button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
  }, rentalMeta("admin_subscription_blocked_no_consent", data));
}

/** Something about a rental's money needs a person. */
export async function sendActionRequiredAdminEmail(data: { rentalId: string; title: string; message: string; forInformation?: boolean }): Promise<void> {
  const what = `Rental #${data.rentalId.slice(-8).toUpperCase()}: ${data.title}`;
  await sendLetter(ADMIN_NOTICE_ADDRESS, `[${data.forInformation ? "Notice" : "Action"}] ${what}`, {
    title: data.forInformation ? "For Your Information" : "Action Required",
    accent: "#f59e0b",
    blocks: [{ strong: what }, data.message],
    button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
  }, rentalMeta("admin_action_required", data));
}

/** A second live subscription was created for a rental. */
export async function sendDuplicateSubscriptionAdminEmail(data: {
  rentalId: string;
  companyName: string;
  keptSubscriptionId: string;
  duplicateSubscriptionId: string;
}): Promise<void> {
  await sendLetter(ADMIN_NOTICE_ADDRESS, `[Action] ${data.companyName}: duplicate Stripe subscription ${data.duplicateSubscriptionId}`, {
    title: "Duplicate Subscription Needs Attention",
    accent: "#b91c1c",
    blocks: [
      "A second Stripe subscription was created for a rental that already had a live one. The app kept the existing subscription and did not attach the new one, so the new one is billing with nothing in the app pointing at it.",
      "In the Stripe dashboard: cancel the duplicate and refund any charge it made.",
      { rows: [["Company", data.companyName], ["Kept", data.keptSubscriptionId], ["Duplicate (cancel and refund)", data.duplicateSubscriptionId]] },
    ],
    button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
  }, rentalMeta("admin_duplicate_subscription", data));
}

// ── The end of a rental ─────────────────────────────────────────────────────

/** `deposit` is null when no first payment was made; its amount is null when it was not recorded. */
export async function sendRentalCancelledEmail(data: RentalEmail & TrailerFields & {
  billingStopped: boolean;
  trailerOut: boolean;
  deposit: { amount: number | null } | null;
  /** Set when the trailer was never picked up: everything paid goes back. "sent": it is on its way already. */
  fullRefund: RefundResult | null;
  /** The reserve fee of a rental that was never picked up, and its refund when we are the ones cancelling. */
  reserveFee: { amount: number; refund: RefundResult | null } | null;
}): Promise<void> {
  const refundLine = (r: RefundResult, what: string) => {
    const amount = r.amount != null ? `, ${formatCents(r.amount)}` : "";
    return r.state === "sent"
      ? `We refunded ${what}${amount}, to the card you paid with. It can take several days to show on your statement.`
      : `We will refund ${what}${amount}.`;
  };
  const deposit = data.deposit && (data.deposit.amount != null ? `your security deposit of ${formatCents(data.deposit.amount)}` : "your security deposit");
  await sendToRenter(data.renterEmail, "Your Deluxe Logistics rental has been cancelled", {
    title: "Your Rental Has Been Cancelled",
    name: data.renterName,
    blocks: [
      `Your rental of the ${data.trailerName} has been cancelled.`,
      data.billingStopped && "Monthly billing has stopped. You will not be charged again for this rental's monthly rent.",
      data.trailerOut && `Please return the trailer to our yard: ${YARD_LINE}`,
      data.fullRefund
        ? refundLine(data.fullRefund, data.reserveFee ? "everything you paid except the reserve fee" : "everything you paid")
        : deposit && `We will handle ${deposit} as described in your rental agreement${data.trailerOut ? ", once the trailer is back and inspected" : ""}. Rent already paid is not refundable.`,
      !!data.reserveFee && (data.reserveFee.refund
        ? refundLine(data.reserveFee.refund, "the reserve fee")
        : `The reserve fee of ${formatCents(data.reserveFee.amount)} is not refunded.`),
    ],
  }, rentalMeta("rental_cancelled", data));
}

export async function sendRentalEndingEmail(data: RentalEmail & TrailerFields & { endsAt: Date; trailerOut: boolean }): Promise<void> {
  const day = billingDay(data.endsAt);
  await sendToRenter(data.renterEmail, `Your Deluxe Logistics rental ends ${day}`, {
    title: "Your Rental Is Ending",
    name: data.renterName,
    blocks: [
      `Your rental of the ${data.trailerName} ends on ${day}, the end of the period you have paid for. You will not be billed for another month.`,
      data.trailerOut && `Please return the trailer by that date to our yard: ${YARD_LINE}`,
      DEPOSIT_HANDLED,
    ],
  }, rentalMeta("rental_ending", data));
}

export async function sendReturnReminderEmail(data: RentalEmail & TrailerFields & {
  companyName: string;
  endDate: Date;
  daysUntilReturn: number;
}): Promise<void> {
  const when = data.daysUntilReturn <= 1 ? "tomorrow" : `in ${data.daysUntilReturn} days`;
  await sendToRenter(data.renterEmail, `Reminder: your trailer return is ${when} (${data.trailerName})`, {
    title: "Trailer Return Reminder",
    accent: data.daysUntilReturn <= 1 ? "#dc2626" : "#f59e0b",
    name: data.renterName,
    blocks: [
      `Your trailer rental is scheduled to end ${when}.`,
      { rows: [["Company", data.companyName], ...trailerRows(data), ["Return date", yardDay(data.endDate)], ["Return to", `${YARD.fullAddress}, ${YARD.landmark}`], ["Yard hours", COMPANY.hours]] },
      "Please confirm the return time with us. If you need to extend your rental, contact us as soon as possible.",
    ],
    button: { label: "Go to Your Dashboard", url: dashboardUrl() },
  }, rentalMeta("return_reminder", data));
}

// ── Pickup and return ───────────────────────────────────────────────────────

export interface QREventData extends RentalEmail, TrailerFields {
  companyName: string;
  confirmedAt: Date;
}

export async function sendPickupConfirmedEmails(data: QREventData & PricedRental & {
  /** Our own link to the trailer's registration, which asks the renter to sign in. */
  registrationUrl: string | null;
  billingActive: boolean;
  /** The paid 30 days start with this pickup; not when a swapped trailer is picked up, or on an older rental. */
  periodStarted: boolean;
  /** When monthly billing first charges; null when it is not set up, or the paid days have passed. */
  firstChargeAt: Date | null;
}): Promise<void> {
  const at = yardTime(data.confirmedAt);
  await Promise.allSettled([
    sendToRenter(data.renterEmail, `Pickup confirmed: ${data.trailerName}`, {
      title: "Pickup Confirmed",
      accent: "#22c55e",
      name: data.renterName,
      blocks: [
        `Your trailer pickup is confirmed and your rental is now in use.${data.periodStarted ? ` Your ${FIRST_PERIOD_DAYS} days started today.` : ""}`,
        { rows: [["Company", data.companyName], ...trailerRows(data), ["Picked up", at]] },
        data.billingActive
          ? `Monthly billing is active.${data.firstChargeAt ? ` Your first payment covers the rental until ${billingDay(data.firstChargeAt)}, when the first monthly charge of ${formatCents(data.monthlyRate + (data.servicePlanMonthly ?? 0))} is made.` : ""} Your dashboard shows your payments and documents.`
          : "Monthly billing is not set up yet. Please set it up from your dashboard.",
        !!data.registrationUrl && "The trailer's registration is at the link below; sign in to open it. Keep a copy in your cab at all times.",
      ],
      button: data.registrationUrl
        ? { label: "Open the Registration", url: data.registrationUrl }
        : { label: "Go to Your Dashboard", url: dashboardUrl() },
    }, rentalMeta("pickup_confirmed_renter", data)),
    sendLetter(ADMIN_NOTICE_ADDRESS, `[Pickup] ${data.companyName} confirmed pickup via QR`, {
      title: "Pickup Confirmed via QR Scan",
      accent: "#22c55e",
      blocks: [
        `${data.companyName} scanned the pickup QR code and confirmed receiving the trailer.`,
        { rows: [["Company", data.companyName], ...trailerRows(data), ["Confirmed", at]] },
      ],
      button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
    }, rentalMeta("pickup_confirmed_admin", data)),
  ]);
}

/** The renter says the trailer is back. Only an admin's confirmation closes the rental. */
export async function sendReturnReportedEmails(data: RentalEmail & TrailerFields & { companyName: string; reportedAt: Date; wasCancelled: boolean }): Promise<void> {
  const at = yardTime(data.reportedAt);
  await Promise.allSettled([
    sendToRenter(data.renterEmail, `Return reported: ${data.trailerName}`, {
      title: "We Got Your Return Report",
      accent: "#f59e0b",
      name: data.renterName,
      blocks: [
        "You told us the trailer is back at our yard. We check the trailer and confirm the return by email.",
        { rows: [["Company", data.companyName], ...trailerRows(data), ["Reported", at]] },
        !data.wasCancelled && "Until we confirm it, your rental stays open and monthly billing goes on as described in your rental agreement.",
      ],
      button: { label: "Go to Your Dashboard", url: dashboardUrl() },
    }, rentalMeta("return_reported_renter", data)),
    sendLetter(ADMIN_NOTICE_ADDRESS, `[Action] ${data.companyName} says the ${data.trailerName} is back: confirm at the yard`, {
      title: "Renter Says the Trailer Is Back",
      accent: "#f59e0b",
      blocks: [
        `${data.companyName} reported the return with the return QR code. Nothing has changed yet: the rental${data.wasCancelled ? " keeps its trailer" : " and its billing go on"} until you confirm that the trailer is at the yard.`,
        { rows: [["Company", data.companyName], ...trailerRows(data), ["Reported", at]] },
      ],
      button: { label: "Check and Confirm", url: adminRentalUrl(data.rentalId) },
    }, rentalMeta("return_reported_admin", data)),
  ]);
}

/** The renter asks to cancel before the pickup. An admin does it, and that email says what was refunded. */
export async function sendCancelRequestEmails(data: RentalEmail & TrailerFields & {
  companyName: string;
  alsoTo?: string;
  note: string | null;
  paid: boolean;
  reserveFeeAmount: number | null;
}): Promise<void> {
  const fee = data.reserveFeeAmount ? `the ${formatCents(data.reserveFeeAmount)} reserve fee` : null;
  await Promise.allSettled([
    sendToRenter(recipients(data.renterEmail, data.alsoTo), "We received your request to cancel your rental", {
      title: "Cancellation Requested",
      accent: "#f59e0b",
      name: data.renterName,
      blocks: [
        `You asked us to cancel your rental of the ${data.trailerName} before pickup. We will cancel it and confirm by email.`,
        data.paid
          ? `Everything you paid is refunded${fee ? ` except ${fee}` : ""}.`
          : !!fee && `The ${formatCents(data.reserveFeeAmount!)} reserve fee is not refunded.`,
      ],
      button: { label: "Go to Your Dashboard", url: dashboardUrl() },
    }, rentalMeta("cancel_request_renter", data)),
    sendLetter(ADMIN_NOTICE_ADDRESS, `[Action] ${data.companyName} asks to cancel the ${data.trailerName} before pickup`, {
      title: "Renter Asked to Cancel",
      accent: "#f59e0b",
      blocks: [
        `The trailer has not been picked up. Cancel the rental on its page${data.paid ? `: that refunds everything paid${fee ? ` except ${fee}` : ""} in the same step` : ""}. Nothing changes until you do.`,
        { rows: [["Company", data.companyName], ...trailerRows(data), ["Their note", data.note]] },
      ],
      button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
    }, rentalMeta("cancel_request_admin", data)),
  ]);
}

/** Notice for a rental that is picked up and has no monthly billing in Stripe, for example one paid outside the site. */
export async function sendNoticeReceivedEmails(data: RentalEmail & TrailerFields & {
  companyName: string;
  alsoTo?: string;
  endsAt: Date;
}): Promise<void> {
  const end = billingDay(data.endsAt);
  const summary: Block = { rows: [["Company", data.companyName], ...trailerRows(data), [`${CANCELLATION_NOTICE_DAYS} days' notice ends`, end]] };
  await Promise.allSettled([
    sendToRenter(recipients(data.renterEmail, data.alsoTo), "We received your notice to end your rental", {
      title: "Notice Received",
      accent: "#f59e0b",
      name: data.renterName,
      blocks: [
        "We received your notice to end your rental.",
        summary,
        `Your ${CANCELLATION_NOTICE_DAYS} days' notice ends on ${end}. The trailer must be returned by then under your rental agreement, to our yard: ${YARD_LINE} Your rental stays open until we confirm the trailer is back.`,
        DEPOSIT_HANDLED,
      ],
      button: { label: "Go to Your Dashboard", url: dashboardUrl() },
    }, rentalMeta("notice_received_renter", data)),
    sendLetter(ADMIN_NOTICE_ADDRESS, `[Notice] ${data.companyName} is ending the rental of the ${data.trailerName}`, {
      title: "Renter Gave Notice",
      accent: "#f59e0b",
      blocks: [
        `${data.companyName} gave notice to end the rental. It has no monthly billing in Stripe, and it stays open until you close it.`,
        summary,
        `Arrange the return for ${end}, then confirm on the rental page that the trailer is back.`,
      ],
      button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
    }, rentalMeta("notice_received_admin", data)),
  ]);
}

export async function sendReturnConfirmedEmails(data: QREventData & { wasCancelled: boolean }): Promise<void> {
  const at = yardTime(data.confirmedAt);
  await Promise.allSettled([
    sendToRenter(data.renterEmail, `Return confirmed: ${data.trailerName}`, {
      title: "Return Confirmed",
      accent: "#3b82f6",
      name: data.renterName,
      blocks: [
        "Your trailer return is confirmed. Thank you for renting from Deluxe Logistics.",
        { rows: [["Company", data.companyName], ...trailerRows(data), ["Returned", at]] },
        `${data.wasCancelled ? "The return is recorded on your cancelled rental." : "Your rental is now completed."} ${DEPOSIT_HANDLED}`,
      ],
      button: { label: "Go to Your Dashboard", url: dashboardUrl() },
    }, rentalMeta("return_confirmed_renter", data)),
    sendLetter(ADMIN_NOTICE_ADDRESS, `[Return] ${data.companyName}: trailer back at the yard`, {
      title: "Return Confirmed",
      accent: "#3b82f6",
      blocks: [
        `An admin confirmed that ${data.companyName}'s trailer is back at the yard. ${data.wasCancelled ? "The rental was already cancelled." : "The rental is now completed."}`,
        { rows: [["Company", data.companyName], ...trailerRows(data), ["Returned", at]] },
      ],
      button: { label: "View Rental", url: adminRentalUrl(data.rentalId) },
    }, rentalMeta("return_confirmed_admin", data)),
  ]);
}

// ── Engine hours (reefers only) ─────────────────────────────────────────────

export async function sendEngineHoursRequest(data: RentalEmail & TrailerFields & {
  companyName: string;
  previousReading: number | null;
  /** Hours are billed on this trailer; otherwise the reading only plans its service. */
  billed: boolean;
}): Promise<void> {
  await sendToRenter(data.renterEmail, `Engine hour reading requested: ${data.trailerName}`, {
    title: "Engine Hour Reading Requested",
    name: data.renterName,
    blocks: [
      "Please send us the current engine hour reading of your trailer's reefer unit.",
      { rows: [["Company", data.companyName], ...trailerRows(data), ["Last reading", data.previousReading != null ? `${data.previousReading.toLocaleString("en-US")} hours` : "None"]] },
      !data.billed && "Engine hours are included in your rate. We use the reading to schedule oil changes and service.",
    ],
    button: { label: "Submit Engine Hours", url: `${domain()}/dashboard/engine-hours/${data.rentalId}` },
  }, rentalMeta("engine_hours_request", data));
}

export async function sendEngineHoursReceivedAdmin(data: TrailerFields & {
  rentalId: string;
  companyName: string;
  currentReading: number;
  hoursUsed: number | null;
  /** Null when hours are included in the rate, or this is the first reading. */
  calculatedCharge: number | null;
}): Promise<void> {
  const charge = data.calculatedCharge ? formatCents(data.calculatedCharge) : null;
  await sendLetter(ADMIN_NOTICE_ADDRESS, `[Engine Hours] ${data.companyName} submitted a reading${charge ? `: ${charge} to bill` : ""}`, {
    title: "Engine Hours Submitted",
    blocks: [
      `${data.companyName} submitted an engine hour reading.`,
      { rows: [
        ...trailerRows(data),
        ["Current reading", `${data.currentReading.toLocaleString("en-US")} hours`],
        ["Hours used", data.hoursUsed != null ? `${data.hoursUsed.toLocaleString("en-US")} hours` : "First reading"],
        ["Charge", charge ?? "None"],
      ] },
    ],
    button: { label: charge ? "View Rental and Bill" : "View Rental", url: adminRentalUrl(data.rentalId) },
  }, rentalMeta("engine_hours_received_admin", data));
}

// ── Driver applications ─────────────────────────────────────────────────────

export interface DriverApplicationEmailData {
  applicationId: string;
  fullName: string;
  email: string;
  phone: string;
  cdlNumber?: string;
  cdlClass: string;
  cdlState: string;
  yearsExperience: number;
  desiredPosition?: string | null;
  hasTwic: boolean;
  hasHazmat: boolean;
  hasTanker: boolean;
  coverLetter?: string | null;
  jobListingTitle?: string | null;
}

const POSITIONS: Record<string, string> = { otr: "OTR", regional: "Regional", local: "Local" };

function driverRows(data: DriverApplicationEmailData): Row[] {
  return [
    ["Applied for", data.jobListingTitle],
    ["CDL", `Class ${data.cdlClass}, ${data.cdlState}`],
    ["Experience", `${data.yearsExperience} ${data.yearsExperience === 1 ? "year" : "years"}`],
    ["Position", POSITIONS[data.desiredPosition ?? ""] ?? "Any"],
    ["Endorsements", [data.hasTwic && "TWIC", data.hasHazmat && "Hazmat", data.hasTanker && "Tanker"].filter(Boolean).join(", ") || "None"],
  ];
}

const driverMeta = (template: string, data: DriverApplicationEmailData): SendMeta => ({ template, entityType: "driver_application", entityId: data.applicationId });

export async function sendDriverApplicationConfirmation(data: DriverApplicationEmailData): Promise<void> {
  await sendLetter(data.email, "We received your driver application", {
    title: "Application Received",
    name: data.fullName,
    blocks: [
      "Thank you for applying to drive for Deluxe Logistics. We have received your application and will review it within 2 business days. If you are a strong match, we will reach out to schedule a quick call.",
      { rows: driverRows(data) },
      "Questions? Write to jobs@trailers.rentals.",
    ],
  }, driverMeta("driver_application_confirmation", data));
}

export async function sendDriverApplicationAdmin(data: DriverApplicationEmailData): Promise<void> {
  await sendLetter(ADMIN_NOTICE_ADDRESS, `[New Driver Application] ${data.fullName}, Class ${data.cdlClass} CDL, ${data.yearsExperience} yrs exp`, {
    title: "New Driver Application",
    blocks: [
      `${data.fullName} submitted a driver application.`,
      { rows: [["Email", data.email], ["Phone", data.phone], ["CDL number", data.cdlNumber], ...driverRows(data)] },
      !!data.coverLetter && { heading: "Applicant's introduction", quote: data.coverLetter },
    ],
    button: { label: "Review Application", url: `${domain()}/admin/driver-applications` },
  }, driverMeta("driver_application_admin", data));
}

// ── Accounts ────────────────────────────────────────────────────────────────

export async function sendAdminSetupEmail(data: { email: string; firstName: string; inviteToken: string; expiresAt?: Date }): Promise<void> {
  await sendLetter(data.email, "You've been invited to join the Deluxe Logistics admin team", {
    title: "Admin Account Setup",
    name: data.firstName,
    blocks: [
      "You've been invited to join the Deluxe Logistics admin team. Set your password to activate your account.",
      { strong: data.expiresAt ? `This link expires ${yardTime(data.expiresAt)}.` : "This link expires in 7 days." },
    ],
    button: { label: "Set Up Your Admin Account", url: inviteUrl("admin", data.inviteToken) },
  }, { template: "admin_setup_email" });
}

export async function sendPasswordResetEmail(data: { email: string; firstName: string; resetToken: string }): Promise<void> {
  await sendLetter(data.email, "Reset your Deluxe Logistics password", {
    title: "Reset Your Password",
    name: data.firstName,
    blocks: ["We received a request to reset your password. This link expires in 1 hour."],
    button: { label: "Reset Password", url: `${domain()}/reset-password/${data.resetToken}` },
    after: [{ small: "If you did not request a password reset, you can ignore this email. Your password will not change." }],
  }, { template: "password_reset" });
}

/** Email address confirmation, after public sign-up. */
export async function sendVerificationEmail(data: { email: string; firstName: string; token: string }): Promise<void> {
  await sendLetter(data.email, "Confirm your email for Deluxe Logistics", {
    title: "Confirm Your Email",
    name: data.firstName,
    blocks: ["Confirm this email address to see your applications and rentals in your account. You may be asked to sign in first. This link expires in 24 hours."],
    button: { label: "Confirm Email", url: `${domain()}/verify-email/${data.token}` },
    after: [{ small: "If you did not create this account, ignore this email." }],
  }, { template: "email_verification" });
}

// ── Contact form ────────────────────────────────────────────────────────────

export async function sendContactFormEmail(data: { name: string; email: string; phone?: string | null; subject: string; message: string }): Promise<void> {
  const letter = renderLetter({
    title: "New Contact Form Submission",
    blocks: [
      { rows: [["Name", data.name], ["Email", data.email], ["Phone", data.phone], ["Subject", data.subject]] },
      { quote: data.message },
    ],
    after: [{ small: "Reply directly to this email to answer." }],
  });
  await sendTracked({ to: ADMIN_NOTICE_ADDRESS, from: FROM, replyTo: data.email, subject: `Contact form: ${data.subject}, from ${data.name}`, ...letter }, { template: "contact_form" });
}
