import { Resend } from "resend";
import { eq, sql } from "drizzle-orm";
import { db } from "./db";
import { emailLogs, users, marketingSuppressions } from "@shared/schema";
import { COMPANY, YARD } from "@shared/constants";
import { CANCELLATION_POLICY, RENEWAL_TERMS_VERSION, formatMonthly, renewalTerms } from "@shared/renewal";
import { SERVICE_PLAN, firstPaymentCents, firstPaymentLines, formatCents, type PricedRental } from "@shared/pricing";
import { makeUnsubscribeToken } from "./unsubscribe";

// EMAIL_FROM's domain must be verified in Resend first: Resend refuses to send
// from any other. "Name <address>" works too.
const FROM = process.env.EMAIL_FROM?.trim() || "noreply@getonprem.com";
// Unset: replies go to FROM. Many of these emails ask the renter to reply, so
// set this to a mailbox somebody reads.
const REPLY_TO = process.env.EMAIL_REPLY_TO?.trim() || undefined;
// These alerts carry applicants' phone, DOT and CDL numbers, so the last
// fallback must be a mailbox the business controls. deluxelogistics.com is not.
const ADMIN_EMAIL = process.env.ADMIN_NOTIFY_EMAIL?.trim() || process.env.ADMIN_EMAIL?.trim() || COMPANY.email;

function isConfigured(): boolean {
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

// ── Reusable branded HTML template ─────────────────────────────────────────
export function emailTemplate(title: string, body: string, accentColor = "#e63946"): string {
  return `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
  <div style="background: #1a0a0c; padding: 20px 30px; border-radius: 8px 8px 0 0;">
    <h1 style="color: ${accentColor}; margin: 0; font-size: 20px;">${title}</h1>
    <p style="color: #94a3b8; margin: 6px 0 0;">Deluxe Logistics Equipment Rental</p>
  </div>
  <div style="background: #fff; padding: 30px; border: 1px solid #e2e8f0; border-radius: 0 0 8px 8px;">
    ${body}
    <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
    <p style="color: #64748b; font-size: 13px;">
      <strong>${COMPANY.name}</strong> &middot; ${COMPANY.fullAddress}<br/>
      <a href="mailto:${COMPANY.email}">${COMPANY.email}</a>
    </p>
  </div>
</div>`;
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

  if (!isConfigured()) {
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
  ${COMPANY.name} &middot; ${COMPANY.fullAddress}
</p>`;
  const text = `${msg.text ?? ""}\n\nUnsubscribe from marketing email: ${unsubscribeUrl}\n${COMPANY.name} · ${COMPANY.fullAddress}`;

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
  intendedUseDetails?: string | null;
  servicePlan?: boolean;
  authorizedUser?: string | null;
  trailerVin?: string;
  trailerType?: string;
  trailerName?: string;
  priceMonthly?: number;
}

function domain(): string {
  return process.env.APP_URL || "https://trailers.rentals";
}

function esc(str: string | null | undefined): string {
  if (!str) return "";
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Renewal terms + cancellation policy, repeated in every billing email so an
// enrolled renter always has a retainable copy (ROSCA / state auto-renewal
// laws). The wording comes from shared/renewal.ts; only the layout lives here.
// A Service Plan row under the Monthly Rate row, in the same table style.
function planRowHtml(cents: number | null | undefined, pad = "6px"): string {
  if (!cents) return "";
  return `<tr><td style="padding: ${pad} 0; color: #64748b;">${SERVICE_PLAN.name}</td><td style="padding: ${pad} 0;">${formatMonthly(cents)}/month — ${esc(SERVICE_PLAN.summary)}</td></tr>`;
}

function planText(cents: number | null | undefined): string {
  return cents ? `\n${SERVICE_PLAN.name}: ${formatMonthly(cents)}/month` : "";
}

// The first payment line by line, in the style of the table it sits in.
function firstPaymentRowsHtml(r: PricedRental, totalLabel: string, pad = "6px"): string {
  const row = (label: string, cents: number, bold = false) =>
    `<tr><td style="padding: ${pad} 0; color: #64748b;">${esc(label)}</td><td style="padding: ${pad} 0;${bold ? " font-weight: bold;" : ""}">${formatCents(cents)}</td></tr>`;
  return firstPaymentLines(r).map((l) => row(l.label, l.cents)).join("") + row(totalLabel, firstPaymentCents(r), true);
}

function firstPaymentText(r: PricedRental, totalLabel: string): string {
  return [...firstPaymentLines(r).map((l) => `${l.label}: ${formatCents(l.cents)}`), `${totalLabel}: ${formatCents(firstPaymentCents(r))}`].join("\n");
}

const DEPOSIT_ONLY_REFUND = "Only the security deposit is refundable, on return of the trailer in satisfactory condition.";

/** A billing date as the renter's dashboard shows it. */
function billingDay(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: COMPANY.timeZone });
}

function renewalTermsHtml(monthlyRateCents: number, servicePlanCents: number, dashboardUrl: string): string {
  return `
    <div style="border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px; margin: 20px 0; font-size: 14px; color: #1e293b; line-height: 1.6;">
      <p style="margin: 0 0 8px;"><strong>Automatic monthly billing</strong></p>
      <p style="margin: 0 0 8px;">${esc(renewalTerms(monthlyRateCents, servicePlanCents))}</p>
      <p style="margin: 0;">Manage or cancel monthly billing in your <a href="${dashboardUrl}" style="color: #e63946;">dashboard</a>. Terms version ${RENEWAL_TERMS_VERSION}.</p>
    </div>`;
}

function renewalTermsText(monthlyRateCents: number, servicePlanCents: number, dashboardUrl: string): string {
  return `Automatic monthly billing: ${renewalTerms(monthlyRateCents, servicePlanCents)}\nManage or cancel monthly billing: ${dashboardUrl}\nTerms version ${RENEWAL_TERMS_VERSION}`;
}

function escApp(app: ApplicationData): ApplicationData {
  return {
    ...app,
    companyName: esc(app.companyName),
    ownerName: esc(app.ownerName),
    email: esc(app.email),
    phone: esc(app.phone),
    dotNumber: esc(app.dotNumber),
    mcNumber: app.mcNumber ? esc(app.mcNumber) : app.mcNumber,
    intendedUse: esc(app.intendedUse),
    intendedUseDetails: app.intendedUseDetails ? esc(app.intendedUseDetails) : app.intendedUseDetails,
    authorizedUser: app.authorizedUser ? esc(app.authorizedUser) : app.authorizedUser,
    trailerVin: app.trailerVin ? esc(app.trailerVin) : app.trailerVin,
    trailerType: app.trailerType ? esc(app.trailerType) : app.trailerType,
    trailerName: app.trailerName ? esc(app.trailerName) : app.trailerName,
  };
}

// ── 1. Admin notification on new application ────────────────────────────────
export async function sendAdminApplicationAlert(rawApp: ApplicationData): Promise<void> {
  const app = escApp(rawApp);

  const reviewUrl = `${domain()}/admin/requests/${app.id}`;
  const price = app.priceMonthly ? `$${(app.priceMonthly / 100).toLocaleString()}/month` : "N/A";

  const html = emailTemplate("New Rental Application", `
    <table style="width: 100%; border-collapse: collapse; margin-bottom: 24px;">
      <tr><td style="padding: 8px 0; color: #64748b; width: 160px;">Company</td><td style="padding: 8px 0; font-weight: bold;">${app.companyName}</td></tr>
      <tr><td style="padding: 8px 0; color: #64748b;">Owner/Officer</td><td style="padding: 8px 0;">${app.ownerName}</td></tr>
      <tr><td style="padding: 8px 0; color: #64748b;">Email</td><td style="padding: 8px 0;"><a href="mailto:${app.email}">${app.email}</a></td></tr>
      <tr><td style="padding: 8px 0; color: #64748b;">Phone</td><td style="padding: 8px 0;">${app.phone}</td></tr>
      <tr><td style="padding: 8px 0; color: #64748b;">DOT Number</td><td style="padding: 8px 0; font-weight: bold;">${app.dotNumber}</td></tr>
      <tr><td style="padding: 8px 0; color: #64748b;">MC Number</td><td style="padding: 8px 0;">${app.mcNumber || "Not provided"}</td></tr>
      <tr><td style="padding: 8px 0; color: #64748b;">Trailer</td><td style="padding: 8px 0;">${app.trailerName || app.trailerType || "N/A"}${app.trailerVin ? ` — VIN: ${app.trailerVin}` : ""}</td></tr>
      <tr><td style="padding: 8px 0; color: #64748b;">Monthly Rate</td><td style="padding: 8px 0;">${price}</td></tr>
      <tr><td style="padding: 8px 0; color: #64748b;">${SERVICE_PLAN.name}</td><td style="padding: 8px 0;">${app.servicePlan ? `<strong>Requested</strong> — ${formatMonthly(SERVICE_PLAN.monthlyCents)}/month (${esc(SERVICE_PLAN.summary)})` : "Not requested"}</td></tr>
      <tr><td style="padding: 8px 0; color: #64748b;">Intended Use</td><td style="padding: 8px 0;">${app.intendedUse}</td></tr>
      ${app.intendedUseDetails ? `<tr><td style="padding: 8px 0; color: #64748b;">Details</td><td style="padding: 8px 0;">${app.intendedUseDetails}</td></tr>` : ""}
      ${app.authorizedUser ? `<tr><td style="padding: 8px 0; color: #64748b;">Authorized User</td><td style="padding: 8px 0;">${app.authorizedUser}</td></tr>` : ""}
    </table>
    <a href="${reviewUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px;">
      Review Application &amp; SAFER Data →
    </a>
    <p style="color: #94a3b8; font-size: 12px; margin-top: 20px;">This link requires admin login.</p>
  `);

  await sendTracked({
    to: ADMIN_EMAIL,
    from: FROM,
    subject: `[Application] ${app.companyName} — ${app.dotNumber}`,
    html,
    text: `New rental application from ${app.companyName}.\nDOT: ${app.dotNumber}\nEmail: ${app.email}\nReview: ${reviewUrl}`,
  }, { template: "admin_application_alert", entityType: "rental_application", entityId: rawApp.id });
}

// ── 2. Renter acknowledgment ────────────────────────────────────────────────
export async function sendRenterAcknowledgment(rawApp: ApplicationData): Promise<void> {
  const app = escApp(rawApp);

  const html = emailTemplate("Application Received", `
    <p>Hi ${app.ownerName},</p>
    <p>We've received your rental application for <strong>${app.trailerName || "your requested trailer"}</strong>.</p>
    ${app.servicePlan ? `<p>You asked for the ${SERVICE_PLAN.name} (${formatMonthly(SERVICE_PLAN.monthlyCents)}/month): ${esc(SERVICE_PLAN.summary)} It is billed with your rent once the rental starts.</p>` : ""}
    <p><strong>What happens next:</strong></p>
    <ul>
      <li>Our team will review your application and DOT/MC information</li>
      <li>We typically respond within 24 hours by email</li>
      <li>You may be asked for additional documentation such as a Certificate of Insurance</li>
    </ul>
    <p>If you have questions in the meantime, reply to this email or call us.</p>
  `);

  await sendTracked({
    to: app.email,
    from: FROM,
    subject: "Your Deluxe Logistics rental application has been received",
    html,
    text: `Hi ${app.ownerName},\n\nWe've received your rental application. Our team will review it and contact you within 24 hours.\n\n${COMPANY.name}\n${COMPANY.fullAddress}`,
  }, { template: "renter_acknowledgment", entityType: "rental_application", entityId: rawApp.id });
}

// ── 3. Rejection email ──────────────────────────────────────────────────────
export async function sendRejectionEmail(rawApp: ApplicationData, reason?: string): Promise<void> {
  const app = escApp(rawApp);
  const safeReason = reason ? esc(reason) : undefined;

  const html = emailTemplate("Application Update", `
    <p>Hi ${app.ownerName},</p>
    <p>Thank you for your interest in renting from Deluxe Logistics. After reviewing your application, we are unable to proceed at this time.</p>
    ${safeReason ? `<p><strong>Reason:</strong> ${safeReason}</p>` : ""}
    <p>You are welcome to reapply in the future. If you have questions, please don't hesitate to reach out.</p>
  `);

  await sendTracked({
    to: app.email,
    from: FROM,
    subject: "Update on your Deluxe Logistics rental application",
    html,
    text: `Hi ${app.ownerName},\n\nThank you for your interest in renting from Deluxe Logistics. After reviewing your application, we are unable to proceed at this time.\n\n${reason ? `Reason: ${reason}\n\n` : ""}Please contact us if you have questions.\n\nDeluxe Logistics Inc.`,
  }, { template: "rejection_email", entityType: "rental_application", entityId: rawApp.id });
}

// ── 4. COI Request email ────────────────────────────────────────────────────
export async function sendCOIRequest(rawApp: ApplicationData): Promise<void> {
  const app = escApp(rawApp);

  const html = emailTemplate("Certificate of Insurance Required", `
    <p>Hi ${app.ownerName},</p>
    <p>Your rental application is progressing well. To finalize the review, we require a <strong>Certificate of Insurance (COI)</strong> naming Deluxe Logistics Inc. as an additional insured/certificate holder.</p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <p style="margin: 0 0 8px; font-weight: bold; color: #1e293b;">Certificate Holder Information:</p>
      <p style="margin: 0; font-family: monospace; font-size: 14px; line-height: 1.8; color: #334155;">
        ${COMPANY.name}<br/>${COMPANY.address}<br/>${COMPANY.city}, ${COMPANY.state} ${COMPANY.zip}
      </p>
    </div>
    <p>Please reply to this email with your COI attached, or email it to <a href="mailto:${COMPANY.email}">${COMPANY.email}</a>. Once received, we will complete our review and get back to you within 24 hours.</p>
  `);

  await sendTracked({
    to: app.email,
    from: FROM,
    subject: "Action required: Certificate of Insurance for your rental application",
    html,
    text: `Hi ${app.ownerName},\n\nTo complete your rental application review, we require a Certificate of Insurance naming:\n\n${COMPANY.name}\n${COMPANY.address}\n${COMPANY.city}, ${COMPANY.state} ${COMPANY.zip}\n\nPlease reply to this email with the COI attached.\n\n${COMPANY.name}`,
  }, { template: "coi_request", entityType: "rental_application", entityId: rawApp.id });
}

// ── 5b. Invite email (after approval) ─────────────────────────────────────
export async function sendInviteEmail(email: string, ownerName: string, inviteToken: string, applicationId?: string): Promise<void> {
  const safeName = esc(ownerName);
  const registerUrl = `${domain()}/register/${inviteToken}`;

  const html = emailTemplate("Your Application Has Been Approved!", `
    <p>Hi ${safeName},</p>
    <p>Congratulations! Your rental application has been approved. Please create your account to access your renter dashboard, upload required documents, and manage your rental.</p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <p style="margin: 0 0 8px; font-weight: bold; color: #1e293b;">You'll need to provide:</p>
      <ul style="margin: 0; padding-left: 20px; color: #334155; line-height: 1.8;">
        <li>A secure password for your account</li>
        <li>Your driver's license number</li>
        <li>Certificate of Insurance (COI)</li>
        <li>Certificate of Authority</li>
      </ul>
    </div>
    <p><strong>This invite link expires in 48 hours.</strong></p>
    <a href="${registerUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      Create Your Account →
    </a>
    <p style="color: #64748b; font-size: 13px;">Or copy and paste: <a href="${registerUrl}" style="color: #e63946;">${registerUrl}</a></p>
  `);

  await sendTracked({
    to: email,
    from: FROM,
    subject: "Your Deluxe Logistics rental application is approved — create your account",
    html,
    text: `Hi ${ownerName},\n\nYour rental application has been approved! Create your account here:\n${registerUrl}\n\nThis link expires in 48 hours.\n\nDeluxe Logistics Inc.`,
  }, { template: "invite_email", entityType: applicationId ? "rental_application" : undefined, entityId: applicationId });
}

// ── 5c. Approval email for a renter who already has an account ─────────────
export async function sendApplicationApprovedEmail(email: string, ownerName: string, applicationId: string): Promise<void> {
  const dashUrl = `${domain()}/dashboard`;
  const html = emailTemplate("Your Application Has Been Approved", `
    <p>Hi ${esc(ownerName)},</p>
    <p>Your rental application has been approved. Sign in with your existing account to see the next step.</p>
    <a href="${dashUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      Go to Your Dashboard →
    </a>
  `);

  await sendTracked({
    to: email,
    from: FROM,
    subject: "Your Deluxe Logistics rental application is approved",
    html,
    text: `Hi ${ownerName},\n\nYour rental application has been approved. Sign in with your existing account to see the next step:\n${dashUrl}\n\nDeluxe Logistics Inc.`,
  }, { template: "application_approved", entityType: "rental_application", entityId: applicationId });
}

// ── 5. More info request email ──────────────────────────────────────────────
export async function sendMoreInfoRequest(rawApp: ApplicationData, questions: string): Promise<void> {
  const app = escApp(rawApp);
  const safeQuestions = esc(questions);

  if (!rawApp.renterToken) {
    console.warn("[email] sendMoreInfoRequest: renterToken missing — skipping email to avoid broken response link");
    return;
  }
  const responseUrl = `${domain()}/applications/respond/${rawApp.renterToken}`;

  const html = emailTemplate("Additional Information Needed", `
    <p>Hi ${app.ownerName},</p>
    <p>Thank you for your rental application. We have a few follow-up questions:</p>
    <div style="background: #f8fafc; border-left: 4px solid #e63946; padding: 16px 20px; margin: 20px 0; border-radius: 0 8px 8px 0;">
      <p style="margin: 0; white-space: pre-line;">${safeQuestions}</p>
    </div>
    <p>You can respond directly through our site or by replying to this email:</p>
    <a href="${responseUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      Submit Your Response →
    </a>
    <p style="color: #64748b; font-size: 13px;">Or copy and paste this link: <a href="${responseUrl}" style="color: #e63946;">${responseUrl}</a></p>
    <p>Once we receive your response, we'll complete the review and get back to you within 24 hours.</p>
  `);

  await sendTracked({
    to: app.email,
    from: FROM,
    subject: "Follow-up questions about your Deluxe Logistics rental application",
    html,
    text: `Hi ${app.ownerName},\n\nWe have a few follow-up questions about your rental application:\n\n${questions}\n\nRespond here: ${responseUrl}\n\nOr reply to this email with your answers.\n\nDeluxe Logistics Inc.`,
  }, { template: "more_info_request", entityType: "rental_application", entityId: rawApp.id });
}

// ── 6. Agreement signed notification ──────────────────────────────────────────
export interface AgreementData {
  rentalId: string;
  companyName: string;
  renterEmail: string;
  renterName: string;
  trailerVin: string;
  trailerType: string;
  monthlyRate: number; // cents
  servicePlanMonthly?: number | null; // cents per month for the optional Service Plan; 0 or null when not taken
  signedAt: Date;
  signedByName: string;
  pickupDate?: Date;
  /** The renter signed changed terms for a rental that is already active, so there is no payment step. */
  amendment?: boolean;
}

export interface AgreementRequestData {
  rentalId: string;
  companyName: string;
  renterEmail: string;
  renterName: string;
  trailerVin: string;
  trailerType: string;
  monthlyRate: number; // cents
  servicePlanMonthly?: number | null; // cents per month for the optional Service Plan; 0 or null when not taken
  /** The renter was sent or signed an earlier version that no longer applies. */
  updated?: boolean;
}

export async function sendAgreementSignedEmails(data: AgreementData): Promise<void> {
  const safeName = esc(data.renterName);
  const safeCompany = esc(data.companyName);
  const safeSignedBy = esc(data.signedByName);
  const safeVin = esc(data.trailerVin);
  const safeType = esc(data.trailerType);
  const safeEmail = esc(data.renterEmail);
  const monthlyStr = `$${(data.monthlyRate / 100).toLocaleString()}/month`;
  const signedDate = data.signedAt.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: COMPANY.timeZone });
  const paymentUrl = `${domain()}/dashboard/payment/${data.rentalId}`;
  const amended = "Your rental carries on as before. The new terms replace the earlier agreement.";
  const nextStepHtml = data.amendment
    ? `<p>${amended}</p>`
    : `<p><strong>Next step:</strong> make your first payment online to activate your rental.</p>
    <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin: 0 0 12px;">${firstPaymentRowsHtml(data, "Total due before pickup")}</table>
    <p style="color: #64748b; font-size: 13px;">${DEPOSIT_ONLY_REFUND}</p>
    <a href="${paymentUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      Make Your First Payment →
    </a>`;
  const nextStepText = data.amendment
    ? amended
    : `Next step: make your first payment online to activate your rental.\n\n${firstPaymentText(data, "Total due before pickup")}\n${DEPOSIT_ONLY_REFUND}\n\nPay here: ${paymentUrl}`;
  const adminLine = data.amendment
    ? "has signed the updated agreement for their active rental. No action is needed."
    : `has signed their rental agreement. They have been emailed a link to make their first payment of ${formatCents(firstPaymentCents(data))}.`;

  // Email to renter
  const renterHtml = emailTemplate("Rental Agreement Signed", `
    <p>Hi ${safeName},</p>
    <p>Thank you for signing your rental agreement. Here's a summary of your agreement:</p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 6px 0; color: #64748b;">Company</td><td style="padding: 6px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Trailer</td><td style="padding: 6px 0;">${safeType} — VIN: ${safeVin}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Monthly Rate</td><td style="padding: 6px 0; font-weight: bold;">${monthlyStr}</td></tr>${planRowHtml(data.servicePlanMonthly, "6px")}
        <tr><td style="padding: 6px 0; color: #64748b;">Signed By</td><td style="padding: 6px 0;">${safeSignedBy}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Date Signed</td><td style="padding: 6px 0;">${esc(signedDate)}</td></tr>
        ${data.pickupDate ? `<tr><td style="padding: 6px 0; color: #64748b;">Requested Pickup</td><td style="padding: 6px 0; font-weight: bold;">${esc(data.pickupDate.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: COMPANY.timeZone }))}</td></tr>` : ""}
      </table>
    </div>
    ${nextStepHtml}
  `);

  // Email to admin
  const adminUrl = `${domain()}/admin/rentals/${data.rentalId}`;
  const adminHtml = emailTemplate(data.amendment ? "Updated Agreement Signed" : "Agreement Signed — Action Required", `
    <p><strong>${safeCompany}</strong> ${adminLine}</p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 6px 0; color: #64748b;">Company</td><td style="padding: 6px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Renter Email</td><td style="padding: 6px 0;"><a href="mailto:${safeEmail}">${safeEmail}</a></td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Trailer</td><td style="padding: 6px 0;">${safeType} — VIN: ${safeVin}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Monthly Rate</td><td style="padding: 6px 0;">${monthlyStr}</td></tr>${planRowHtml(data.servicePlanMonthly, "6px")}
        <tr><td style="padding: 6px 0; color: #64748b;">Signed By</td><td style="padding: 6px 0;">${safeSignedBy}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Date</td><td style="padding: 6px 0;">${esc(signedDate)}</td></tr>
        ${data.pickupDate ? `<tr><td style="padding: 6px 0; color: #64748b;">Requested Pickup</td><td style="padding: 6px 0; font-weight: bold; color: #e63946;">${esc(data.pickupDate.toLocaleString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" }))}</td></tr>` : ""}
      </table>
    </div>
    <a href="${adminUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      View Rental in Admin →
    </a>
  `);

  await Promise.allSettled([
    sendTracked({
      to: data.renterEmail,
      from: FROM,
      subject: "Your Deluxe Logistics rental agreement is signed",
      html: renterHtml,
      text: `Hi ${data.renterName},\n\nYour rental agreement has been signed. Summary:\n\nCompany: ${data.companyName}\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nRate: ${monthlyStr}${planText(data.servicePlanMonthly)}\nSigned By: ${data.signedByName}\nDate: ${signedDate}\n\n${nextStepText}\n\nDeluxe Logistics Inc.`,
    }, { template: "agreement_signed_renter", entityType: "rental", entityId: data.rentalId }),
    sendTracked({
      to: ADMIN_EMAIL,
      from: FROM,
      subject: data.amendment ? `Updated agreement signed: ${data.companyName}` : `[ACTION NEEDED] Agreement signed — ${data.companyName} awaiting payment`,
      html: adminHtml,
      text: `${data.companyName} ${adminLine}\n\nCompany: ${data.companyName}\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nRate: ${monthlyStr}\nSigned By: ${data.signedByName}\nDate: ${signedDate}${data.pickupDate ? `\nRequested Pickup: ${data.pickupDate.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}\n\nView: ${adminUrl}`,
    }, { template: "agreement_signed_admin", entityType: "rental", entityId: data.rentalId }),
  ]);
}

// ── 7. Agreement request email (admin triggers "please sign" to renter) ─────
export async function sendAgreementRequestEmail(data: AgreementRequestData): Promise<void> {
  const safeName = esc(data.renterName);
  const safeCompany = esc(data.companyName);
  const safeVin = esc(data.trailerVin);
  const safeType = esc(data.trailerType);
  const monthlyStr = `$${(data.monthlyRate / 100).toLocaleString()}/month`;
  const signUrl = `${domain()}/dashboard/sign-agreement/${data.rentalId}`;
  const updatedNote = "This is an updated agreement. It replaces the earlier version, which no longer applies.";

  const html = emailTemplate(data.updated ? "Your Updated Rental Agreement is Ready to Sign" : "Your Rental Agreement is Ready to Sign", `
    <p>Hi ${safeName},</p>
    ${data.updated ? `<p><strong>${updatedNote}</strong></p>` : ""}
    <p>Great news — your rental agreement for <strong>${safeType} (VIN: ${safeVin})</strong> is ready for your electronic signature.</p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 6px 0; color: #64748b;">Company</td><td style="padding: 6px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Equipment</td><td style="padding: 6px 0;">${safeType} — VIN: ${safeVin}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Monthly Rate</td><td style="padding: 6px 0; font-weight: bold;">${monthlyStr}</td></tr>${planRowHtml(data.servicePlanMonthly, "6px")}
        <tr><td style="padding: 6px 0; color: #64748b;">No Mileage Fees</td><td style="padding: 6px 0; color: #22c55e; font-weight: bold;">Unlimited Miles</td></tr>
      </table>
    </div>
    <p>You'll choose your preferred pickup date when you sign. After signing, your first payment activates the rental:</p>
    <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin: 0 0 12px;">${firstPaymentRowsHtml(data, "Total due before pickup")}</table>
    <p style="color: #64748b; font-size: 13px;">${DEPOSIT_ONLY_REFUND}</p>
    <a href="${signUrl}" style="display: inline-block; background: #e63946; color: white; padding: 14px 32px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 16px; margin-bottom: 16px;">
      Review &amp; Sign Agreement →
    </a>
    <p style="color: #64748b; font-size: 13px;">Or copy and paste: <a href="${signUrl}" style="color: #e63946;">${signUrl}</a></p>
    <p><strong>What to have ready:</strong></p>
    <ul style="color: #64748b; font-size: 13px; margin: 0; padding-left: 20px; line-height: 1.8;">
      <li>Your full legal name for the signature</li>
      <li>Your preferred pickup date and time</li>
    </ul>
  `);

  await sendTracked({
    to: data.renterEmail,
    from: FROM,
    subject: `Action Required: Sign your ${data.updated ? "updated " : ""}rental agreement — ${data.trailerType} (${data.trailerVin})`,
    html,
    text: `Hi ${data.renterName},\n\n${data.updated ? `${updatedNote}\n\n` : ""}Your rental agreement for ${data.trailerType} VIN: ${data.trailerVin} is ready to sign.\n\nMonthly Rate: ${monthlyStr}${planText(data.servicePlanMonthly)}\nNo mileage fees\n\nAfter signing, your first payment activates the rental:\n${firstPaymentText(data, "Total due before pickup")}\n${DEPOSIT_ONLY_REFUND}\n\nSign here: ${signUrl}\n\nDeluxe Logistics Inc.`,
  }, { template: "agreement_request", entityType: "rental", entityId: data.rentalId });
}

// ── 7b. Changes an admin makes to a rental ──────────────────────────────────
interface RenterRentalEmail {
  rentalId: string;
  renterEmail: string;
  renterName: string;
  /** Year, make, type and unit number: what the renter would look for in the yard. */
  trailerName: string;
}

// These four are plain letters: the same sentences make the HTML and the text
// version, so neither can leave something out.
async function sendRenterLetter(
  to: RenterRentalEmail,
  letter: { title: string; subject: string; template: string; paragraphs: string[]; rows?: [string, string][]; button?: { label: string; url: string } },
): Promise<void> {
  const { title, subject, template, paragraphs, rows = [], button } = letter;
  const html = emailTemplate(title, `
    <p>Hi ${esc(to.renterName)},</p>
    ${paragraphs.map((p) => `<p>${esc(p)}</p>`).join("\n    ")}
    ${rows.length ? `<table style="width: 100%; border-collapse: collapse; font-size: 14px; margin: 16px 0;">${rows.map(([k, v]) => `<tr><td style="padding: 6px 0; color: #64748b;">${esc(k)}</td><td style="padding: 6px 0; font-weight: bold;">${esc(v)}</td></tr>`).join("")}</table>` : ""}
    ${button ? `<a href="${button.url}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">${esc(button.label)}</a>
    <p style="color: #64748b; font-size: 13px;">Or copy and paste: <a href="${button.url}" style="color: #e63946;">${button.url}</a></p>` : ""}
    <p>Questions? Write to ${COMPANY.email}.</p>
  `);
  const text = [
    `Hi ${to.renterName},`,
    ...paragraphs,
    ...(rows.length ? [rows.map(([k, v]) => `${k}: ${v}`).join("\n")] : []),
    ...(button ? [`${button.label}: ${button.url}`] : []),
    `Questions? Write to ${COMPANY.email}.`,
    COMPANY.name,
  ].join("\n\n");
  await sendTracked({ to: to.renterEmail, from: FROM, subject, html, text }, { template, entityType: "rental", entityId: to.rentalId });
}

/** An active rental's trailer, rate or Service Plan changed; the renter signs the new agreement. */
export async function sendAgreementChangeEmail(data: RenterRentalEmail & {
  trailerVin: string;
  monthlyRate: number;
  servicePlanMonthly: number;
  /** What the change does to billing, when it was just made. */
  billing?: { nextChargeAt: Date | null; prorated: boolean };
}): Promise<void> {
  const total = formatCents(data.monthlyRate + data.servicePlanMonthly);
  const next = data.billing?.nextChargeAt ? billingDay(data.billing.nextChargeAt) : null;
  await sendRenterLetter(data, {
    title: "Your Rental Agreement Has Changed",
    subject: "Action Required: Sign your updated rental agreement",
    template: "agreement_change_request",
    paragraphs: [
      "The terms of your active rental have changed. Please review and sign the updated agreement. Your rental carries on in the meantime.",
      `Monthly billing is ${total} from ${next ? `your next bill on ${next}` : "your next monthly bill"}.`
        + (data.billing?.prorated ? " That bill also includes a charge or credit for the rest of the current month." : ""),
      "If you did not expect this change, contact us before you sign.",
    ],
    rows: [
      ["Trailer", data.trailerName],
      ["VIN", data.trailerVin],
      ["Monthly rate", `${formatCents(data.monthlyRate)}/month`],
      ...(data.servicePlanMonthly > 0 ? [[SERVICE_PLAN.name, `${formatCents(data.servicePlanMonthly)}/month`] as [string, string]] : []),
    ],
    button: { label: "Review and Sign", url: `${domain()}/dashboard/sign-agreement/${data.rentalId}` },
  });
}

export async function sendPaymentLinkEmail(data: RenterRentalEmail & { monthlyRate: number; servicePlanMonthly: number }): Promise<void> {
  await sendRenterLetter(data, {
    title: "Your First Payment",
    subject: "Action Required: Make your first rental payment",
    template: "payment_link",
    paragraphs: [
      `Your agreement for the ${data.trailerName} is signed. Your first payment activates the rental and is due before pickup.`,
      DEPOSIT_ONLY_REFUND,
    ],
    rows: [
      ...firstPaymentLines(data).map((l) => [l.label, formatCents(l.cents)] as [string, string]),
      ["Total due before pickup", formatCents(firstPaymentCents(data))],
    ],
    button: { label: "Make Your First Payment", url: `${domain()}/dashboard/payment/${data.rentalId}` },
  });
}

/** `deposit` is null when no first payment was made; its amount is null when it was not recorded. */
export async function sendRentalCancelledEmail(data: RenterRentalEmail & {
  billingStopped: boolean;
  trailerOut: boolean;
  deposit: { amount: number | null } | null;
}): Promise<void> {
  const deposit = data.deposit && (data.deposit.amount != null ? `your security deposit of ${formatCents(data.deposit.amount)}` : "your security deposit");
  await sendRenterLetter(data, {
    title: "Your Rental Has Been Cancelled",
    subject: "Your Deluxe Logistics rental has been cancelled",
    template: "rental_cancelled",
    paragraphs: [
      `Your rental of the ${data.trailerName} has been cancelled.`,
      ...(data.billingStopped ? ["Monthly billing has stopped. You will not be charged again for this rental's monthly rent."] : []),
      ...(data.trailerOut ? [`Please return the trailer to our yard: ${YARD.fullAddress}, ${YARD.landmark}. Yard hours: ${COMPANY.hours}.`] : []),
      ...(deposit ? [`We will handle ${deposit} as described in your rental agreement${data.trailerOut ? ", once the trailer is back and inspected" : ""}. Rent already paid is not refundable.`] : []),
    ],
  });
}

export async function sendRentalEndingEmail(data: RenterRentalEmail & { endsAt: Date; trailerOut: boolean }): Promise<void> {
  const day = billingDay(data.endsAt);
  await sendRenterLetter(data, {
    title: "Your Rental Is Ending",
    subject: `Your Deluxe Logistics rental ends ${day}`,
    template: "rental_ending",
    paragraphs: [
      `Your rental of the ${data.trailerName} ends on ${day}, the end of the period you have paid for. You will not be billed for another month.`,
      ...(data.trailerOut ? [`Please return the trailer by that date to our yard: ${YARD.fullAddress}, ${YARD.landmark}. Yard hours: ${COMPANY.hours}.`] : []),
      "Your security deposit is handled as described in your rental agreement.",
    ],
  });
}

// ── 8a. Admin notification when deposit received ──────────────────────────────
export async function sendDepositReceivedAdminEmail(data: {
  rentalId: string;
  companyName: string;
  trailerVin: string;
  trailerType: string;
  monthlyRate: number;
  servicePlanMonthly?: number | null; // cents per month for the optional Service Plan; 0 or null when not taken
  paymentIntentId?: string;
  offlineMethod?: string; // how it was paid when an admin recorded it outside Stripe
}): Promise<void> {
  const adminUrl = `${domain()}/admin/rentals/${data.rentalId}`;
  const monthlyStr = `$${(data.monthlyRate / 100).toLocaleString()}/month`;


  const html = emailTemplate("First Payment Received", `
    <p>The first payment is in and the rental is active.</p>
    <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin: 16px 0;">
      <tr><td style="padding: 5px 0; color: #64748b;">Company</td><td style="padding: 5px 0; font-weight: bold;">${esc(data.companyName)}</td></tr>
      <tr><td style="padding: 5px 0; color: #64748b;">Trailer</td><td style="padding: 5px 0;">${esc(data.trailerType)} — VIN: ${esc(data.trailerVin)}</td></tr>
      <tr><td style="padding: 5px 0; color: #64748b;">Monthly Rate</td><td style="padding: 5px 0; color: #16a34a; font-weight: bold;">${monthlyStr}</td></tr>${planRowHtml(data.servicePlanMonthly, "5px")}
      ${firstPaymentRowsHtml(data, "Total received", "5px")}
      ${data.offlineMethod ? `<tr><td style="padding: 5px 0; color: #64748b;">Paid by</td><td style="padding: 5px 0;">${esc(data.offlineMethod)} (recorded by an admin)</td></tr>` : ""}
      ${data.paymentIntentId ? `<tr><td style="padding: 5px 0; color: #64748b;">Stripe PI</td><td style="padding: 5px 0; font-family: monospace; font-size: 12px;">${esc(data.paymentIntentId)}</td></tr>` : ""}
    </table>
    <a href="${adminUrl}" style="display: inline-block; background: #e63946; color: white; padding: 10px 22px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 14px;">
      View Rental →
    </a>
  `, "#22c55e");

  await sendTracked({
    to: ADMIN_EMAIL,
    from: FROM,
    subject: `[First payment] ${data.companyName} — ${data.trailerType} rental now active`,
    html,
    text: `First payment received.\n\nCompany: ${data.companyName}\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nMonthly: ${monthlyStr}${planText(data.servicePlanMonthly)}\n${firstPaymentText(data, "Total received")}${data.offlineMethod ? `\nPaid by: ${data.offlineMethod} (recorded by an admin)` : ""}\n\nView: ${adminUrl}`,
  }, { template: "admin_deposit_notification", entityType: "rental", entityId: data.rentalId });
}

// ── 8. Deposit confirmed / rental activated email ─────────────────────────────
export interface DepositConfirmedData {
  rentalId: string;
  companyName: string;
  renterEmail: string;
  renterName: string;
  trailerVin: string;
  trailerType: string;
  monthlyRate: number; // cents
  servicePlanMonthly?: number | null; // cents per month for the optional Service Plan; 0 or null when not taken
  // false when the payment was taken without recorded renewal consent, so the
  // renter still has to start monthly billing from the dashboard
  subscriptionStarted: boolean;
  nextChargeAt: Date | null; // end of the days the first payment covers; null when they have passed
}

export async function sendDepositConfirmedEmail(data: DepositConfirmedData): Promise<void> {
  const safeName = esc(data.renterName);
  const safeCompany = esc(data.companyName);
  const safeVin = esc(data.trailerVin);
  const safeType = esc(data.trailerType);
  const monthlyStr = `$${(data.monthlyRate / 100).toLocaleString()}/month`;
  const totalStr = formatMonthly(data.monthlyRate + (data.servicePlanMonthly ?? 0));
  const dashboardUrl = `${domain()}/dashboard`;
  const next = data.nextChargeAt ? billingDay(data.nextChargeAt) : null;
  const covered = next ? `Your first payment covers the rental until ${next}.` : "The days covered by your first payment have passed.";
  const billingLine = data.subscriptionStarted
    ? next
      ? `Your first monthly charge of ${totalStr} is on ${next}, then on the same day each month`
      : `Monthly billing of ${totalStr} has started and repeats on the same day each month`
    : `Monthly billing is not set up yet: start it from your dashboard before pickup. ${covered}`;

  const html = emailTemplate("Your Rental is Now Active!", `
    <p>Hi ${safeName},</p>
    <p>We received your first payment and your rental is now <strong style="color: #16a34a;">active</strong>.</p>
    <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 6px 0; color: #64748b;">Company</td><td style="padding: 6px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Trailer</td><td style="padding: 6px 0;">${safeType} — VIN: ${safeVin}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Monthly Rate</td><td style="padding: 6px 0; font-weight: bold; color: #16a34a;">${monthlyStr}</td></tr>${planRowHtml(data.servicePlanMonthly, "6px")}
        <tr><td style="padding: 6px 0; color: #64748b;">Status</td><td style="padding: 6px 0; font-weight: bold; color: #16a34a;">Active ✓</td></tr>
        ${firstPaymentRowsHtml(data, "Total paid")}
      </table>
    </div>
    <p style="color: #64748b; font-size: 13px;">${DEPOSIT_ONLY_REFUND}</p>
    <p><strong>What's next:</strong></p>
    <ul style="color: #374151; font-size: 14px; padding-left: 20px; line-height: 2;">
      <li>Coordinate pickup timing with our team</li>
      <li>${billingLine}</li>
      <li>Track your rental status and documents in your dashboard</li>
    </ul>
    ${renewalTermsHtml(data.monthlyRate, data.servicePlanMonthly ?? 0, dashboardUrl)}
    <a href="${dashboardUrl}" style="display: inline-block; background: #16a34a; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      View Your Dashboard →
    </a>
  `, "#22c55e");

  await sendTracked({
    to: data.renterEmail,
    from: FROM,
    subject: `Your Deluxe Logistics rental is now active — ${data.trailerType} (${data.trailerVin})`,
    html,
    text: `Hi ${data.renterName},\n\nWe received your first payment and your rental is now active.\n\nCompany: ${data.companyName}\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nMonthly Rate: ${monthlyStr}${planText(data.servicePlanMonthly)}\n\n${firstPaymentText(data, "Total paid")}\n${DEPOSIT_ONLY_REFUND}\n\n${billingLine}\n\n${renewalTermsText(data.monthlyRate, data.servicePlanMonthly ?? 0, dashboardUrl)}\n\nLog in to your dashboard: ${dashboardUrl}\n\nDeluxe Logistics Inc.`,
  }, { template: "deposit_confirmed", entityType: "rental", entityId: data.rentalId });
}

// ── Renter requested subscription cancellation ───────────────────────────────
export interface SubscriptionCancelRequestedData {
  rentalId: string;
  renterEmail: string;
  renterName: string;
  companyName: string;
  trailerType: string;
  trailerVin: string;
  monthlyRate: number; // cents
  servicePlanMonthly?: number | null; // cents per month for the optional Service Plan; 0 or null when not taken
  endsAt: Date;        // later of the Stripe period end and 30 days from the request
}

export async function sendSubscriptionCancelRequestedEmails(data: SubscriptionCancelRequestedData): Promise<void> {
  const safeName = esc(data.renterName);
  const safeCompany = esc(data.companyName);
  const safeVin = esc(data.trailerVin);
  const safeType = esc(data.trailerType);
  const monthlyStr = `$${(data.monthlyRate / 100).toLocaleString()}/month`;
  // Same zone as the dashboard, so the renter is told one date everywhere.
  const endStr = data.endsAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: COMPANY.timeZone });
  const dashboardUrl = `${domain()}/dashboard`;
  const adminUrl = `${domain()}/admin/rentals/${data.rentalId}`;

  const renterHtml = emailTemplate("Cancellation Received", `
    <p>Hi ${safeName},</p>
    <p>We received your request to stop monthly billing. Your request is binding and your subscription is now set to end on <strong>${endStr}</strong>, the later of the end of the current billing month and 30 days from your request.</p>
    <div style="background: #fff7ed; border: 1px solid #fed7aa; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 6px 0; color: #64748b;">Company</td><td style="padding: 6px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Trailer</td><td style="padding: 6px 0;">${safeType} — VIN: ${safeVin}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Monthly Rate</td><td style="padding: 6px 0;">${monthlyStr}</td></tr>${planRowHtml(data.servicePlanMonthly, "6px")}
        <tr><td style="padding: 6px 0; color: #64748b;">Billing Ends</td><td style="padding: 6px 0; font-weight: bold; color: #ea580c;">${endStr}</td></tr>
      </table>
    </div>
    <p><strong>What this means:</strong></p>
    <ul style="color: #374151; font-size: 14px; padding-left: 20px; line-height: 2;">
      <li>Monthly rent stops after ${endStr}. A monthly renewal that falls before that date is billed in full; nothing is charged after it.</li>
      <li>The trailer must be returned by ${endStr} under your rental agreement.</li>
      <li>Amounts owed under the agreement, such as late fees or damage, may still apply.</li>
      <li>Your security deposit is handled as described in your rental agreement.</li>
    </ul>
    <p style="color: #374151; font-size: 14px;">${esc(CANCELLATION_POLICY)}</p>
    <p style="color: #64748b; font-size: 13px;">Questions? Reply to this email or contact ${COMPANY.email}.</p>
    <a href="${dashboardUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      View Your Dashboard →
    </a>
  `, "#f59e0b");

  const adminHtml = emailTemplate("Renter Requested Cancellation", `
    <p>A renter has asked to stop monthly billing. The Stripe subscription is set to cancel on the date below (the later of the period end and 30 days from the request); the rental stays active until then.</p>
    <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin: 16px 0;">
      <tr><td style="padding: 5px 0; color: #64748b;">Company</td><td style="padding: 5px 0; font-weight: bold;">${safeCompany}</td></tr>
      <tr><td style="padding: 5px 0; color: #64748b;">Renter</td><td style="padding: 5px 0;">${safeName} (${esc(data.renterEmail)})</td></tr>
      <tr><td style="padding: 5px 0; color: #64748b;">Trailer</td><td style="padding: 5px 0;">${safeType} — VIN: ${safeVin}</td></tr>
      <tr><td style="padding: 5px 0; color: #64748b;">Monthly Rate</td><td style="padding: 5px 0;">${monthlyStr}</td></tr>${planRowHtml(data.servicePlanMonthly, "5px")}
      <tr><td style="padding: 5px 0; color: #64748b;">Billing Ends</td><td style="padding: 5px 0; font-weight: bold; color: #ea580c;">${endStr}</td></tr>
    </table>
    <p style="color: #374151; font-size: 14px;">Arrange the return for ${endStr} and refund the security deposit (the deposit only, not the first month's rent) after inspection.</p>
    <a href="${adminUrl}" style="display: inline-block; background: #e63946; color: white; padding: 10px 22px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 14px;">
      View Rental →
    </a>
  `, "#f59e0b");

  await Promise.allSettled([
    sendTracked({
      to: data.renterEmail,
      from: FROM,
      subject: `Cancellation received — billing ends ${endStr} (${data.trailerType} ${data.trailerVin})`,
      html: renterHtml,
      text: `Hi ${data.renterName},\n\nWe received your request to stop monthly billing. Your request is binding and your subscription ends on ${endStr}, the later of the end of the current billing month and 30 days from your request.\n\nCompany: ${data.companyName}\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nMonthly Rate: ${monthlyStr}${planText(data.servicePlanMonthly)}\n\nMonthly rent stops after ${endStr}. The trailer must be returned by ${endStr} under your rental agreement. Amounts owed under the agreement, such as late fees, engine-hour charges or damage, may still apply. Your security deposit is handled as described in your rental agreement.\n\n${CANCELLATION_POLICY}\n\nDashboard: ${dashboardUrl}\n\n${COMPANY.name}`,
    }, { template: "subscription_cancel_requested", entityType: "rental", entityId: data.rentalId }),
    sendTracked({
      to: ADMIN_EMAIL,
      from: FROM,
      subject: `[Cancellation] ${data.companyName} — ${data.trailerType} billing ends ${endStr}`,
      html: adminHtml,
      text: `Renter requested cancellation.\n\nCompany: ${data.companyName}\nRenter: ${data.renterName} (${data.renterEmail})\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nBilling ends: ${endStr}\n\nView: ${adminUrl}`,
    }, { template: "admin_subscription_cancel_requested", entityType: "rental", entityId: data.rentalId }),
  ]);
}

// ── Monthly billing started (dashboard Checkout path) ────────────────────────
// Sent from the checkout.session.completed webhook once the subscription the
// renter set up from the dashboard exists. Acknowledgment the renter keeps:
// the renewal terms they agreed to, the cancellation policy, dashboard link.
export interface SubscriptionStartedData {
  rentalId: string;
  renterEmail: string;
  renterName: string;
  companyName: string;
  trailerType: string;
  trailerVin: string;
  monthlyRate: number; // cents
  servicePlanMonthly?: number | null; // cents per month for the optional Service Plan; 0 or null when not taken
  renewalTermsVersion: string | null;
  firstChargeAt: Date | null; // null when billing started with a charge today
}

export async function sendSubscriptionStartedEmail(data: SubscriptionStartedData): Promise<void> {
  const safeName = esc(data.renterName);
  const safeCompany = esc(data.companyName);
  const safeVin = esc(data.trailerVin);
  const safeType = esc(data.trailerType);
  const monthlyStr = `${formatMonthly(data.monthlyRate)}/month`;
  const dashboardUrl = `${domain()}/dashboard`;
  const versionNote = data.renewalTermsVersion ? ` You agreed to terms version ${esc(data.renewalTermsVersion)}.` : "";
  const total = formatMonthly(data.monthlyRate + (data.servicePlanMonthly ?? 0));
  const chargeLine = data.firstChargeAt
    ? `Your first monthly charge of ${total} is on ${billingDay(data.firstChargeAt)}. Your first payment covers the rental until then.`
    : `Your first monthly charge of ${total} is made today, then on the same day each month.`;

  const html = emailTemplate("Monthly Billing Started", `
    <p>Hi ${safeName},</p>
    <p>Monthly billing for your trailer rental is now set up. This email is your copy of the terms you agreed to.${versionNote}</p>
    <p><strong>${chargeLine}</strong></p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 6px 0; color: #64748b;">Company</td><td style="padding: 6px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Trailer</td><td style="padding: 6px 0;">${safeType} — VIN: ${safeVin}</td></tr>
        <tr><td style="padding: 6px 0; color: #64748b;">Monthly Rate</td><td style="padding: 6px 0; font-weight: bold;">${monthlyStr}</td></tr>${planRowHtml(data.servicePlanMonthly, "6px")}
      </table>
    </div>
    ${renewalTermsHtml(data.monthlyRate, data.servicePlanMonthly ?? 0, dashboardUrl)}
    <p><strong>Cancellation policy:</strong> ${esc(CANCELLATION_POLICY)}</p>
    <a href="${dashboardUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      View Your Dashboard →
    </a>
  `);

  await sendTracked({
    to: data.renterEmail,
    from: FROM,
    subject: `Monthly billing started — ${data.trailerType} (${data.trailerVin})`,
    html,
    text: `Hi ${data.renterName},\n\nMonthly billing for your trailer rental is now set up. This email is your copy of the terms you agreed to.${data.renewalTermsVersion ? ` Terms version ${data.renewalTermsVersion}.` : ""}\n\n${chargeLine}\n\nCompany: ${data.companyName}\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nMonthly Rate: ${monthlyStr}${planText(data.servicePlanMonthly)}\n\n${renewalTermsText(data.monthlyRate, data.servicePlanMonthly ?? 0, dashboardUrl)}\n\nCancellation policy: ${CANCELLATION_POLICY}\n\nDashboard: ${dashboardUrl}\n\n${COMPANY.name}`,
  }, { template: "subscription_started", entityType: "rental", entityId: data.rentalId });
}

// ── Admin: subscription not auto-created because consent is missing ─────────
export async function sendSubscriptionBlockedNoConsentAdminEmail(data: {
  rentalId: string;
  companyName: string;
  trailerType: string;
  trailerVin: string;
  monthlyRate: number; // cents
  servicePlanMonthly?: number | null; // cents per month for the optional Service Plan; 0 or null when not taken
}): Promise<void> {
  const adminUrl = `${domain()}/admin/rentals/${data.rentalId}`;
  const monthlyStr = `${formatMonthly(data.monthlyRate)}/month`;

  const html = emailTemplate("Subscription Not Started: No Renewal Consent", `
    <p>The first payment for this rental was recorded, but the rental has no recorded consent to automatic monthly renewal, so no Stripe subscription was created. The rental is active without monthly billing.</p>
    <p>The renter can start monthly billing from their dashboard (that path records consent first). Do not create the subscription by hand until consent is on file.</p>
    <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin: 16px 0;">
      <tr><td style="padding: 5px 0; color: #64748b;">Company</td><td style="padding: 5px 0; font-weight: bold;">${esc(data.companyName)}</td></tr>
      <tr><td style="padding: 5px 0; color: #64748b;">Trailer</td><td style="padding: 5px 0;">${esc(data.trailerType)} — VIN: ${esc(data.trailerVin)}</td></tr>
      <tr><td style="padding: 5px 0; color: #64748b;">Monthly Rate</td><td style="padding: 5px 0;">${monthlyStr}</td></tr>${planRowHtml(data.servicePlanMonthly, "5px")}
    </table>
    <a href="${adminUrl}" style="display: inline-block; background: #e63946; color: white; padding: 10px 22px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 14px;">
      View Rental →
    </a>
  `, "#f59e0b");

  await sendTracked({
    to: ADMIN_EMAIL,
    from: FROM,
    subject: `[Action] ${data.companyName} — first payment in, no renewal consent, subscription not started`,
    html,
    text: `First payment recorded but no renewal consent is recorded, so no subscription was created.\n\nCompany: ${data.companyName}\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nMonthly: ${monthlyStr}${planText(data.servicePlanMonthly)}\n\nThe renter can start monthly billing from their dashboard.\n\nView: ${adminUrl}`,
  }, { template: "admin_subscription_blocked_no_consent", entityType: "rental", entityId: data.rentalId });
}

// ── Admin: something about a rental's money needs a person ──────────────────
export async function sendActionRequiredAdminEmail(data: { rentalId: string; title: string; message: string }): Promise<void> {
  const adminUrl = `${domain()}/admin/rentals/${data.rentalId}`;
  const ref = data.rentalId.slice(-8).toUpperCase();
  const html = emailTemplate("Action Required", `
    <p><strong>Rental #${esc(ref)}: ${esc(data.title)}</strong></p>
    <p>${esc(data.message)}</p>
    <a href="${adminUrl}" style="display: inline-block; background: #e63946; color: white; padding: 10px 22px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 14px;">
      View Rental →
    </a>
  `, "#f59e0b");
  await sendTracked({
    to: ADMIN_EMAIL,
    from: FROM,
    subject: `[Action] Rental #${ref}: ${data.title}`,
    html,
    text: `Rental #${ref}: ${data.title}\n\n${data.message}\n\nView: ${adminUrl}`,
  }, { template: "admin_action_required", entityType: "rental", entityId: data.rentalId });
}

// ── Admin: a second live subscription was created for a rental ──────────────
export async function sendDuplicateSubscriptionAdminEmail(data: {
  rentalId: string;
  companyName: string;
  keptSubscriptionId: string;
  duplicateSubscriptionId: string;
}): Promise<void> {
  const adminUrl = `${domain()}/admin/rentals/${data.rentalId}`;
  const html = emailTemplate("Duplicate Subscription Needs Attention", `
    <p>A second Stripe subscription was created for a rental that already had a live one. The app kept the existing subscription and did <strong>not</strong> attach the new one, so the new one is billing with nothing in the app pointing at it.</p>
    <p>In the Stripe dashboard: cancel the duplicate and refund any charge it made.</p>
    <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin: 16px 0;">
      <tr><td style="padding: 5px 0; color: #64748b;">Company</td><td style="padding: 5px 0; font-weight: bold;">${esc(data.companyName)}</td></tr>
      <tr><td style="padding: 5px 0; color: #64748b;">Kept</td><td style="padding: 5px 0; font-family: monospace;">${esc(data.keptSubscriptionId)}</td></tr>
      <tr><td style="padding: 5px 0; color: #64748b;">Duplicate (cancel + refund)</td><td style="padding: 5px 0; font-family: monospace; color: #b91c1c;">${esc(data.duplicateSubscriptionId)}</td></tr>
    </table>
    <a href="${adminUrl}" style="display: inline-block; background: #e63946; color: white; padding: 10px 22px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 14px;">
      View Rental →
    </a>
  `, "#b91c1c");

  await sendTracked({
    to: ADMIN_EMAIL,
    from: FROM,
    subject: `[Action] ${data.companyName} — duplicate Stripe subscription ${data.duplicateSubscriptionId}`,
    html,
    text: `A second Stripe subscription was created for a rental that already had a live one.\n\nCompany: ${data.companyName}\nKept: ${data.keptSubscriptionId}\nDuplicate (cancel + refund in Stripe): ${data.duplicateSubscriptionId}\n\nView: ${adminUrl}`,
  }, { template: "admin_duplicate_subscription", entityType: "rental", entityId: data.rentalId });
}

// ── Monthly invoice email ─────────────────────────────────────────────────────
export interface MonthlyInvoiceEmailData {
  rentalId?: string;
  renterEmail: string;
  renterName: string;
  companyName: string;
  trailerType: string;
  trailerVin: string;
  amount: number;         // cents
  monthlyRate: number;    // cents; the recurring rate the renewal terms quote
  servicePlanMonthly?: number | null; // cents per month for the optional Service Plan; 0 or null when not taken
  invoiceUrl: string | null;
  pdfUrl: string | null;
  billingPeriod?: string; // e.g. "May 2026"
}

export async function sendMonthlyInvoiceEmail(data: MonthlyInvoiceEmailData): Promise<void> {

  const safeName    = esc(data.renterName);
  const safeCompany = esc(data.companyName);
  const safeType    = esc(data.trailerType);
  const safeVin     = esc(data.trailerVin);
  const amountStr   = `$${(data.amount / 100).toLocaleString()}`;
  const period      = data.billingPeriod ? esc(data.billingPeriod) : "this month";
  const dashUrl     = `${domain()}/dashboard`;

  const html = emailTemplate("Monthly Invoice", `
    <p>Hi ${safeName},</p>
    <p>Your monthly rental invoice for <strong>${period}</strong> is ready. Your card on file will be charged automatically, so there is nothing you need to do.</p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #64748b;">Company</td><td style="padding: 4px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Trailer</td><td style="padding: 4px 0;">${safeType} — VIN ${safeVin}</td></tr>
        <tr style="border-top: 1px solid #e2e8f0;">
          <td style="padding: 8px 0 4px; font-weight: bold; color: #1e293b;">Amount Due</td>
          <td style="padding: 8px 0 4px; font-weight: bold; font-size: 18px; color: #f59e0b;">${amountStr}</td>
        </tr>
      </table>
    </div>
    ${data.invoiceUrl ? `<a href="${esc(data.invoiceUrl)}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">View Invoice →</a>` : ""}
    <p style="color: #64748b; font-size: 13px;">You can also view your payment history in your <a href="${dashUrl}" style="color: #e63946;">dashboard</a>.</p>
    ${renewalTermsHtml(data.monthlyRate, data.servicePlanMonthly ?? 0, dashUrl)}
  `, "#f59e0b");

  const rawPeriod = data.billingPeriod ?? "this month";
  await sendTracked({
    to: data.renterEmail,
    from: FROM,
    subject: `Invoice for ${rawPeriod} — ${data.trailerType} rental (${data.trailerVin})`,
    html,
    text: `Hi ${data.renterName},\n\nYour monthly rental invoice for ${rawPeriod} is ready. Your card on file will be charged automatically, so there is nothing you need to do.\n\nAmount: ${amountStr}\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\n\n${data.invoiceUrl ? `View invoice: ${data.invoiceUrl}\n\n` : ''}${renewalTermsText(data.monthlyRate, data.servicePlanMonthly ?? 0, dashUrl)}\n\nQuestions? ${COMPANY.email}\n\n${COMPANY.name}`,
  }, { template: "monthly_invoice", entityType: data.rentalId ? "rental" : undefined, entityId: data.rentalId });
}

// ── QR Pickup confirmed notification ──────────────────────────────────────────
export interface QREventData {
  rentalId: string;
  companyName: string;
  renterEmail: string;
  renterName: string;
  trailerVin: string;
  trailerType: string;
  confirmedAt: Date;
}

export async function sendPickupConfirmedEmails(data: QREventData): Promise<void> {
  const adminUrl = `${domain()}/admin/rentals/${data.rentalId}`;
  const safeName = esc(data.renterName);
  const safeCompany = esc(data.companyName);
  const safeVin = esc(data.trailerVin);
  const safeType = esc(data.trailerType);
  const dateStr = esc(data.confirmedAt.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }));
  const dashUrl = `${domain()}/dashboard`;

  const renterHtml = emailTemplate("Pickup Confirmed!", `
    <p>Hi ${safeName},</p>
    <p>Your trailer pickup has been confirmed. Welcome aboard!</p>
    <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 16px 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #64748b;">Company</td><td style="padding: 4px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Trailer</td><td style="padding: 4px 0;">${safeType} — VIN: ${safeVin}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Pickup Confirmed</td><td style="padding: 4px 0; color: #16a34a;">${dateStr}</td></tr>
      </table>
    </div>
    <p>Your rental is now <strong style="color: #16a34a;">in use</strong>. Monthly billing is active. View your dashboard to track invoices and documents.</p>
    <a href="${dashUrl}" style="display: inline-block; background: #16a34a; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      View Dashboard →
    </a>
  `, "#22c55e");

  const adminHtml = emailTemplate("Pickup Confirmed via QR Scan", `
    <p><strong>${safeCompany}</strong> has scanned the pickup QR code and confirmed trailer receipt.</p>
    <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin: 16px 0;">
      <tr><td style="padding: 4px 0; color: #64748b;">Company</td><td style="padding: 4px 0;">${safeCompany}</td></tr>
      <tr><td style="padding: 4px 0; color: #64748b;">Trailer</td><td style="padding: 4px 0;">${safeType} — VIN: ${safeVin}</td></tr>
      <tr><td style="padding: 4px 0; color: #64748b;">Confirmed At</td><td style="padding: 4px 0; color: #16a34a;">${dateStr}</td></tr>
    </table>
    <a href="${adminUrl}" style="display: inline-block; background: #e63946; color: white; padding: 10px 22px; border-radius: 6px; text-decoration: none; font-weight: bold;">View Rental →</a>
  `, "#22c55e");

  await Promise.allSettled([
    sendTracked({ to: data.renterEmail, from: FROM, subject: `Pickup confirmed — ${data.trailerType} (${data.trailerVin})`, html: renterHtml, text: `Hi ${data.renterName},\n\nYour trailer pickup has been confirmed.\n\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nPickup Time: ${dateStr}\n\nView your dashboard: ${dashUrl}\n\nDeluxe Logistics Inc.` }, { template: "pickup_confirmed_renter", entityType: "rental", entityId: data.rentalId }),
    sendTracked({ to: ADMIN_EMAIL, from: FROM, subject: `[Pickup] ${data.companyName} confirmed pickup via QR`, html: adminHtml, text: `${data.companyName} confirmed pickup via QR scan at ${dateStr}.\n\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\n\nView: ${adminUrl}` }, { template: "pickup_confirmed_admin", entityType: "rental", entityId: data.rentalId }),
  ]);
}

export async function sendReturnConfirmedEmails(data: QREventData): Promise<void> {
  const adminUrl = `${domain()}/admin/rentals/${data.rentalId}`;
  const safeName = esc(data.renterName);
  const safeCompany = esc(data.companyName);
  const safeVin = esc(data.trailerVin);
  const safeType = esc(data.trailerType);
  const dateStr = esc(data.confirmedAt.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" }));
  const dashUrl = `${domain()}/dashboard`;

  const renterHtml = emailTemplate("Return Confirmed — Thank You!", `
    <p>Hi ${safeName},</p>
    <p>Your trailer return has been confirmed. Thank you for choosing Deluxe Logistics!</p>
    <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #64748b;">Company</td><td style="padding: 4px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Trailer</td><td style="padding: 4px 0;">${safeType} — VIN: ${safeVin}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Return Confirmed</td><td style="padding: 4px 0; color: #2563eb;">${dateStr}</td></tr>
      </table>
    </div>
    <p>Your rental has been marked as <strong>completed</strong>. Any outstanding invoices will be finalized shortly.</p>
    <a href="${dashUrl}" style="display: inline-block; background: #2563eb; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      View Dashboard →
    </a>
  `, "#3b82f6");

  const adminHtml = emailTemplate("Return Confirmed via QR Scan", `
    <p><strong>${safeCompany}</strong> has scanned the return QR code and confirmed trailer return. Rental is now <strong>completed</strong>.</p>
    <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin: 16px 0;">
      <tr><td style="padding: 4px 0; color: #64748b;">Company</td><td style="padding: 4px 0;">${safeCompany}</td></tr>
      <tr><td style="padding: 4px 0; color: #64748b;">Trailer</td><td style="padding: 4px 0;">${safeType} — VIN: ${safeVin}</td></tr>
      <tr><td style="padding: 4px 0; color: #64748b;">Return Time</td><td style="padding: 4px 0; color: #2563eb;">${dateStr}</td></tr>
    </table>
    <a href="${adminUrl}" style="display: inline-block; background: #e63946; color: white; padding: 10px 22px; border-radius: 6px; text-decoration: none; font-weight: bold;">View Rental →</a>
  `, "#3b82f6");

  await Promise.allSettled([
    sendTracked({ to: data.renterEmail, from: FROM, subject: `Return confirmed — ${data.trailerType} (${data.trailerVin}) — Thank you!`, html: renterHtml, text: `Hi ${data.renterName},\n\nYour trailer return has been confirmed.\n\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nReturn Time: ${dateStr}\n\nThank you for choosing Deluxe Logistics!\n\nDeluxe Logistics Inc.` }, { template: "return_confirmed_renter", entityType: "rental", entityId: data.rentalId }),
    sendTracked({ to: ADMIN_EMAIL, from: FROM, subject: `[Return] ${data.companyName} returned trailer via QR`, html: adminHtml, text: `${data.companyName} confirmed return via QR scan at ${dateStr}.\n\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\n\nView: ${adminUrl}` }, { template: "return_confirmed_admin", entityType: "rental", entityId: data.rentalId }),
  ]);
}

// ── Engine Hours: Request email ─────────────────────────────────────────────
export interface EngineHoursRequestData {
  rentalId: string;
  renterEmail: string;
  renterName: string;
  companyName: string;
  trailerVin: string;
  trailerType: string;
  previousReading?: number | null;
}

export async function sendEngineHoursRequest(data: EngineHoursRequestData): Promise<void> {
  const dashboardUrl = `/dashboard/engine-hours/${data.rentalId}`;
  // Link to login with a redirect param so logged-out users land directly on the submission page
  const submitUrl = `${domain()}/login?redirect=${encodeURIComponent(dashboardUrl)}`;
  const safeName = esc(data.renterName);
  const safeCompany = esc(data.companyName);
  const safeVin = esc(data.trailerVin);
  const safeType = esc(data.trailerType);
  const prevReading = data.previousReading != null ? data.previousReading.toLocaleString() : "None";

  const html = emailTemplate("Engine Hour Reading Requested", `
    <p>Hi ${safeName},</p>
    <p>Deluxe Logistics is requesting your current reefer engine hour reading for your trailer.</p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #64748b;">Company</td><td style="padding: 4px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Trailer</td><td style="padding: 4px 0;">${safeType} — VIN: ${safeVin}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Last Reading</td><td style="padding: 4px 0;">${prevReading} hours</td></tr>
      </table>
    </div>
    <p>Please submit your current hour reading using the button below:</p>
    <a href="${esc(submitUrl)}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      Submit Engine Hours →
    </a>
    <p style="color: #64748b; font-size: 13px;">Or paste this link: <a href="${esc(submitUrl)}" style="color: #e63946;">${esc(submitUrl)}</a></p>
  `);

  await sendTracked({
    to: data.renterEmail,
    from: FROM,
    subject: `Engine hour reading requested — ${data.trailerType} VIN ${data.trailerVin}`,
    html,
    text: `Hi ${data.renterName},\n\nDeluxe Logistics is requesting your current reefer engine hour reading.\n\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nLast Reading: ${prevReading} hours\n\nSubmit here: ${submitUrl}\n\nDeluxe Logistics Inc.`,
  }, { template: "engine_hours_request", entityType: "rental", entityId: data.rentalId });
}

// ── Engine Hours: Admin notification when renter submits ───────────────────
export interface EngineHoursSubmittedData {
  rentalId: string;
  companyName: string;
  trailerVin: string;
  trailerType: string;
  currentReading: number;
  hoursUsed: number | null;
  calculatedCharge: number | null;
}

export async function sendEngineHoursReceivedAdmin(data: EngineHoursSubmittedData): Promise<void> {
  const adminUrl = `${domain()}/admin/rentals/${data.rentalId}`;
  const safeCompany = esc(data.companyName);
  const safeVin = esc(data.trailerVin);
  const safeType = esc(data.trailerType);
  const chargeStr = data.calculatedCharge != null ? `$${(data.calculatedCharge / 100).toLocaleString()}` : "N/A";

  const html = emailTemplate("Engine Hours Submitted", `
    <p><strong>${safeCompany}</strong> has submitted an engine hour reading.</p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #64748b;">Trailer</td><td style="padding: 4px 0;">${safeType} — VIN: ${safeVin}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Current Reading</td><td style="padding: 4px 0; font-weight: bold;">${data.currentReading.toLocaleString()} hrs</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Hours Used</td><td style="padding: 4px 0;">${data.hoursUsed != null ? data.hoursUsed.toLocaleString() + " hrs" : "N/A"}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Calculated Charge</td><td style="padding: 4px 0; font-weight: bold; color: #e63946;">${chargeStr}</td></tr>
      </table>
    </div>
    <a href="${esc(adminUrl)}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px;">
      View Rental &amp; Bill →
    </a>
  `);

  await sendTracked({
    to: ADMIN_EMAIL,
    from: FROM,
    subject: `[Engine Hours] ${data.companyName} submitted reading — ${chargeStr} due`,
    html,
    text: `${data.companyName} submitted an engine hour reading.\n\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nReading: ${data.currentReading} hrs\nHours Used: ${data.hoursUsed ?? "N/A"}\nCharge: ${chargeStr}\n\nView: ${adminUrl}\n\nDeluxe Logistics Inc.`,
  }, { template: "engine_hours_received_admin", entityType: "rental", entityId: data.rentalId });
}

// ── Document Submission Emails ────────────────────────────────────────────

export interface DocumentsSubmittedData {
  companyId: string;
  companyName: string;
  renterEmail: string;
  renterName?: string | null;
  documents: Array<{ type: string; fileName: string }>;
  resubmission?: boolean;
}

const DOC_LABELS: Record<string, string> = {
  coi: "Certificate of Insurance",
  certificate_of_authority: "Certificate of Authority",
  drivers_license: "Driver's License",
  registration: "Registration",
  agreement: "Rental Agreement",
};

function docLabel(type: string): string {
  return DOC_LABELS[type] ?? type;
}

// Admin alert: a company submitted (or re-submitted) its documents for review.
export async function sendDocumentsSubmittedAdminEmail(data: DocumentsSubmittedData): Promise<void> {
  const adminUrl = `${domain()}/admin/requests`;
  const safeCompany = esc(data.companyName);
  const rows = data.documents.map(d =>
    `<tr><td style="padding: 4px 0; color: #64748b;">${esc(docLabel(d.type))}</td><td style="padding: 4px 0;">${esc(d.fileName)}</td></tr>`
  ).join("");
  const heading = data.resubmission ? "Documents Re-submitted" : "Documents Submitted for Review";
  const lead = data.resubmission
    ? `<strong>${safeCompany}</strong> has updated and re-submitted their documents.`
    : `<strong>${safeCompany}</strong> has submitted their documents for review.`;

  const html = emailTemplate(heading, `
    <p>${lead}</p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        ${rows}
      </table>
    </div>
    <a href="${esc(adminUrl)}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px;">
      Review Documents &rarr;
    </a>
  `);

  const textList = data.documents.map(d => `- ${docLabel(d.type)}: ${d.fileName}`).join("\n");
  await sendTracked({
    to: ADMIN_EMAIL,
    from: FROM,
    subject: `[Documents] ${data.companyName} ${data.resubmission ? "re-submitted" : "submitted"} documents for review`,
    html,
    text: `${data.companyName} ${data.resubmission ? "re-submitted" : "submitted"} documents for review.\n\n${textList}\n\nReview: ${adminUrl}\n\nDeluxe Logistics Inc.`,
  }, { template: "documents_submitted_admin", entityType: "company", entityId: data.companyId });
}

// Renter confirmation: we received your documents.
export async function sendDocumentsReceivedRenterEmail(data: DocumentsSubmittedData): Promise<void> {
  const greeting = data.renterName ? `Hi ${esc(data.renterName)},` : "Hi,";
  const html = emailTemplate("Documents Received", `
    <p>${greeting}</p>
    <p>We've received your documents and our team will review them shortly. We typically respond within 24 hours by email.</p>
    <p>If anything needs correcting, we'll let you know and you can re-upload from your dashboard.</p>
  `);

  await sendTracked({
    to: data.renterEmail,
    from: FROM,
    subject: "We've received your documents — Deluxe Logistics",
    html,
    text: `${data.renterName ? `Hi ${data.renterName},` : "Hi,"}\n\nWe've received your documents and will review them within 24 hours.\n\n${COMPANY.name}\n${COMPANY.fullAddress}`,
  }, { template: "documents_received_renter", entityType: "company", entityId: data.companyId });
}

// ── Driver Application Emails ─────────────────────────────────────────────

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

export async function sendDriverApplicationConfirmation(data: DriverApplicationEmailData): Promise<void> {
  const safeName = esc(data.fullName);
  const positionLabel = data.desiredPosition === "otr" ? "OTR" : data.desiredPosition === "regional" ? "Regional" : data.desiredPosition === "local" ? "Local" : "Any";
  const endorsements = [data.hasTwic && "TWIC", data.hasHazmat && "Hazmat", data.hasTanker && "Tanker"].filter(Boolean).join(", ") || "None";

  const html = emailTemplate("Application Received", `
    <p>Hi <strong>${safeName}</strong>,</p>
    <p>Thank you for applying to drive for Deluxe Logistics. We've received your application and will review it within 2 business days. If you're a strong match, we'll reach out to schedule a quick call.</p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px 20px; margin: 20px 0;">
      <p style="font-weight: bold; margin: 0 0 10px; font-size: 14px;">Your Application Summary</p>
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #64748b; width: 40%;">CDL Class</td><td style="padding: 4px 0;">Class ${esc(data.cdlClass)} — ${esc(data.cdlState)}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Experience</td><td style="padding: 4px 0;">${data.yearsExperience} year(s)</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Position</td><td style="padding: 4px 0;">${positionLabel}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Endorsements</td><td style="padding: 4px 0;">${endorsements}</td></tr>
      </table>
    </div>
    <p style="font-size: 13px; color: #64748b;">Questions? Reply to this email or contact us at jobs@trailers.rentals.</p>
    <p style="font-size: 13px; color: #64748b;">— The Deluxe Logistics Team</p>
  `);

  await sendTracked({
    to: data.email,
    from: FROM,
    subject: "We received your driver application — Deluxe Logistics",
    html,
    text: `Hi ${data.fullName},\n\nThank you for applying to drive for Deluxe Logistics. We'll review your application within 2 business days.\n\nCDL: Class ${data.cdlClass} (${data.cdlState})\nExperience: ${data.yearsExperience} year(s)\nPosition: ${positionLabel}\nEndorsements: ${endorsements}\n\nQuestions? Email jobs@trailers.rentals\n\n— Deluxe Logistics Inc.`,
  }, { template: "driver_application_confirmation", entityType: "driver_application", entityId: data.applicationId });
}

export async function sendDriverApplicationAdmin(data: DriverApplicationEmailData): Promise<void> {
  const safeName = esc(data.fullName);
  const adminUrl = `${domain()}/admin/driver-applications`;
  const positionLabel = data.desiredPosition === "otr" ? "OTR" : data.desiredPosition === "regional" ? "Regional" : data.desiredPosition === "local" ? "Local" : "Any";
  const endorsements = [data.hasTwic && "TWIC", data.hasHazmat && "Hazmat", data.hasTanker && "Tanker"].filter(Boolean).join(", ") || "None";

  const html = emailTemplate("New Driver Application", `
    <p><strong>${safeName}</strong> submitted a driver application.</p>
    ${data.jobListingTitle ? `<p style="color: #64748b; font-size: 13px;">Applied for: <strong>${esc(data.jobListingTitle)}</strong></p>` : ""}
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #64748b; width: 40%;">Email</td><td style="padding: 4px 0;">${esc(data.email)}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Phone</td><td style="padding: 4px 0;">${esc(data.phone)}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">CDL Class</td><td style="padding: 4px 0;">Class ${esc(data.cdlClass)} — ${esc(data.cdlState)}</td></tr>
        ${data.cdlNumber ? `<tr><td style="padding: 4px 0; color: #64748b;">CDL Number</td><td style="padding: 4px 0; font-family: monospace;">${esc(data.cdlNumber)}</td></tr>` : ""}
        <tr><td style="padding: 4px 0; color: #64748b;">Experience</td><td style="padding: 4px 0;">${data.yearsExperience} year(s)</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Position</td><td style="padding: 4px 0;">${positionLabel}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Endorsements</td><td style="padding: 4px 0;">${endorsements}</td></tr>
      </table>
    </div>
    ${data.coverLetter ? `
    <div style="background: #f8fafc; border-left: 4px solid #e63946; padding: 12px 16px; margin: 16px 0; border-radius: 0 6px 6px 0;">
      <p style="font-size: 12px; font-weight: bold; color: #64748b; margin: 0 0 6px; text-transform: uppercase; letter-spacing: 0.05em;">Applicant's Introduction</p>
      <p style="font-size: 14px; color: #1e293b; margin: 0; white-space: pre-line;">${esc(data.coverLetter)}</p>
    </div>` : ""}
    <a href="${esc(adminUrl)}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px;">
      Review Application →
    </a>
  `);

  await sendTracked({
    to: ADMIN_EMAIL,
    from: FROM,
    subject: `[New Driver Application] ${data.fullName} — Class ${data.cdlClass} CDL, ${data.yearsExperience} yrs exp`,
    html,
    text: `New driver application from ${data.fullName}${data.jobListingTitle ? ` (Position: ${data.jobListingTitle})` : ""}\n\nEmail: ${data.email}\nPhone: ${data.phone}\nCDL: Class ${data.cdlClass} (${data.cdlState})${data.cdlNumber ? `\nCDL Number: ${data.cdlNumber}` : ""}\nExperience: ${data.yearsExperience} yr(s)\nPosition: ${positionLabel}\nEndorsements: ${endorsements}${data.coverLetter ? `\n\nIntroduction:\n${data.coverLetter}` : ""}\n\nReview: ${adminUrl}\n\nDeluxe Logistics Inc.`,
  }, { template: "driver_application_admin", entityType: "driver_application", entityId: data.applicationId });
}

// ── Admin account setup email ───────────────────────────────────────────
export async function sendAdminSetupEmail(data: {
  email: string;
  firstName: string;
  lastName: string;
  inviteToken: string;
}): Promise<void> {
  const setupUrl = `${domain()}/register/admin/${data.inviteToken}`;
  const safeName = esc(data.firstName);

  const html = emailTemplate("Admin Account Setup", `
    <p>Hi ${safeName},</p>
    <p>You've been invited to join the Deluxe Logistics admin team. Click the link below to set your password and activate your account.</p>
    <p><strong>This invitation link expires in 7 days.</strong></p>
    <a href="${setupUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      Set Up Your Admin Account →
    </a>
    <p style="color: #64748b; font-size: 13px;">Or copy and paste: <a href="${setupUrl}" style="color: #e63946;">${setupUrl}</a></p>
  `);

  await sendTracked({
    to: data.email,
    from: FROM,
    subject: "You've been invited to join the Deluxe Logistics admin team",
    html,
    text: `Hi ${data.firstName},\n\nYou've been invited to join the Deluxe Logistics admin portal. Set up your account here:\n${setupUrl}\n\nThis link expires in 7 days.\n\nDeluxe Logistics Inc.`,
  }, { template: "admin_setup_email" });
}

// ── Registration delivery email (sent on check-in completion) ────────────
export interface RegistrationEmailData {
  renterEmail: string;
  renterName: string;
  companyName: string;
  trailerVin: string;
  trailerType: string;
  registrationUrl: string;
}

export async function sendRegistrationEmail(data: RegistrationEmailData): Promise<void> {
  const safeName = esc(data.renterName);
  const safeCompany = esc(data.companyName);
  const safeVin = esc(data.trailerVin);
  const safeType = esc(data.trailerType);

  const html = emailTemplate("Trailer Registration Document", `
    <p>Hi ${safeName},</p>
    <p>Your trailer pickup has been confirmed. The registration for your trailer is at the link below; sign in to open it. Please keep a copy in your cab at all times.</p>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #64748b;">Company</td><td style="padding: 4px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Trailer</td><td style="padding: 4px 0;">${safeType} — VIN: ${safeVin}</td></tr>
      </table>
    </div>
    <a href="${esc(data.registrationUrl)}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      View Registration Document →
    </a>
    <p style="color: #64748b; font-size: 13px;">Or copy the link: <a href="${esc(data.registrationUrl)}" style="color: #e63946;">${esc(data.registrationUrl)}</a></p>
  `);

  await sendTracked({
    to: data.renterEmail,
    from: FROM,
    subject: `Trailer registration — ${data.trailerType} VIN ${data.trailerVin}`,
    html,
    text: `Hi ${data.renterName},\n\nYour trailer pickup has been confirmed. Your trailer registration is at this link; sign in to open it:\n\n${data.registrationUrl}\n\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\nCompany: ${data.companyName}\n\nKeep a copy in your cab at all times.\n\nDeluxe Logistics Inc.`,
  }, { template: "registration_email" });
}

// ── Password Reset email ─────────────────────────────────────────────────────
export async function sendPasswordResetEmail(data: {
  email: string;
  firstName: string;
  resetToken: string;
}): Promise<void> {
  const resetUrl = `${domain()}/reset-password/${data.resetToken}`;
  const safeName = esc(data.firstName || "there");

  const html = emailTemplate("Reset Your Password", `
    <p>Hi ${safeName},</p>
    <p>We received a request to reset your password. Click the button below to set a new password. This link expires in <strong>1 hour</strong>.</p>
    <a href="${resetUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin: 16px 0;">
      Reset Password →
    </a>
    <p style="color: #64748b; font-size: 13px;">Or copy and paste: <a href="${resetUrl}" style="color: #e63946;">${resetUrl}</a></p>
    <p style="color: #94a3b8; font-size: 12px; margin-top: 20px;">If you did not request a password reset, you can safely ignore this email. Your password will not change.</p>
  `);

  await sendTracked({
    to: data.email,
    from: FROM,
    subject: "Reset your Deluxe Logistics password",
    html,
    text: `Hi ${data.firstName || "there"},\n\nClick here to reset your password:\n${resetUrl}\n\nThis link expires in 1 hour.\n\nIf you didn't request a reset, ignore this email.\n\nDeluxe Logistics Inc.`,
  }, { template: "password_reset" });
}

// ── Email address confirmation (after public sign-up) ────────────────────────
export async function sendVerificationEmail(data: { email: string; firstName: string; token: string }): Promise<void> {
  const verifyUrl = `${domain()}/verify-email/${data.token}`;
  const html = emailTemplate("Confirm Your Email", `
    <p>Hi ${esc(data.firstName || "there")},</p>
    <p>Confirm this email address to see your applications and rentals in your account. You may be asked to sign in first. This link expires in <strong>24 hours</strong>.</p>
    <a href="${verifyUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin: 16px 0;">
      Confirm Email →
    </a>
    <p style="color: #64748b; font-size: 13px;">Or copy and paste: <a href="${verifyUrl}" style="color: #e63946;">${verifyUrl}</a></p>
    <p style="color: #94a3b8; font-size: 12px; margin-top: 20px;">If you did not create this account, ignore this email.</p>
  `);

  await sendTracked({
    to: data.email,
    from: FROM,
    subject: "Confirm your email for Deluxe Logistics",
    html,
    text: `Hi ${data.firstName || "there"},\n\nConfirm this email address to see your applications and rentals in your account. You may be asked to sign in first:\n${verifyUrl}\n\nThis link expires in 24 hours. If you did not create this account, ignore this email.\n\nDeluxe Logistics Inc.`,
  }, { template: "email_verification" });
}

// ── Return Reminder email ─────────────────────────────────────────────────────
export async function sendReturnReminderEmail(data: {
  renterEmail: string;
  renterName: string;
  companyName: string;
  trailerVin: string;
  trailerType: string;
  endDate: Date;
  daysUntilReturn: number;
  rentalId: string;
}): Promise<void> {
  const safeName = esc(data.renterName);
  const safeCompany = esc(data.companyName);
  const safeVin = esc(data.trailerVin);
  const safeType = esc(data.trailerType);
  const dateStr = esc(data.endDate.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" }));
  const dashUrl = `${domain()}/dashboard`;
  const urgencyColor = data.daysUntilReturn <= 1 ? "#dc2626" : "#f59e0b";
  const urgencyLabel = data.daysUntilReturn <= 1 ? "Tomorrow" : `${data.daysUntilReturn} days`;

  const html = emailTemplate("Trailer Return Reminder", `
    <p>Hi ${safeName},</p>
    <p>This is a reminder that your trailer rental is scheduled to end <strong style="color: ${urgencyColor};">${urgencyLabel === "Tomorrow" ? "tomorrow" : `in ${data.daysUntilReturn} days`}</strong>.</p>
    <div style="background: #fef3c7; border: 1px solid #fcd34d; border-radius: 8px; padding: 16px 20px; margin: 20px 0;">
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #64748b;">Company</td><td style="padding: 4px 0; font-weight: bold;">${safeCompany}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Trailer</td><td style="padding: 4px 0;">${safeType} — VIN: ${safeVin}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Return Date</td><td style="padding: 4px 0; font-weight: bold; color: ${urgencyColor};">${dateStr}</td></tr>
        <tr><td style="padding: 4px 0; color: #64748b;">Days Remaining</td><td style="padding: 4px 0; font-weight: bold; color: ${urgencyColor};">${urgencyLabel}</td></tr>
      </table>
    </div>
    <p>Please coordinate trailer return logistics with our team. If you need to extend your rental, contact us as soon as possible.</p>
    <a href="${dashUrl}" style="display: inline-block; background: #e63946; color: white; padding: 12px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 15px; margin-bottom: 16px;">
      View Dashboard →
    </a>
  `, urgencyColor);

  const reminderSubject = `Reminder: Your trailer return is ${urgencyLabel === "Tomorrow" ? "tomorrow" : `in ${data.daysUntilReturn} days`} — ${safeType} VIN ${safeVin}`;
  await sendTracked({
    to: data.renterEmail,
    from: FROM,
    subject: reminderSubject,
    html,
    text: `Hi ${data.renterName},\n\nYour trailer rental ends in ${data.daysUntilReturn} day(s) on ${data.endDate.toLocaleDateString()}.\n\nTrailer: ${data.trailerType} VIN: ${data.trailerVin}\n\nPlease coordinate return logistics with our team.\n\nView dashboard: ${dashUrl}\n\nDeluxe Logistics Inc.`,
  }, { template: "return_reminder", entityType: "rental", entityId: data.rentalId });
}

export async function sendContactFormEmail(data: {
  name: string;
  email: string;
  phone?: string | null;
  subject: string;
  message: string;
}): Promise<void> {
  const html = `
<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff;">
  <div style="background: #1a1a1a; padding: 24px 32px;">
    <h2 style="color: #ffffff; margin: 0; font-size: 20px;">New Contact Form Submission</h2>
    <p style="color: #9ca3af; margin: 4px 0 0; font-size: 14px;">Deluxe Logistics Inc. Website</p>
  </div>
  <div style="padding: 32px;">
    <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin-bottom: 24px;">
      <tr><td style="padding: 6px 0; color: #64748b; width: 100px;">Name</td><td style="padding: 6px 0; font-weight: bold;">${esc(data.name)}</td></tr>
      <tr><td style="padding: 6px 0; color: #64748b;">Email</td><td style="padding: 6px 0;"><a href="mailto:${esc(data.email)}" style="color: #e63946;">${esc(data.email)}</a></td></tr>
      ${data.phone ? `<tr><td style="padding: 6px 0; color: #64748b;">Phone</td><td style="padding: 6px 0;">${esc(data.phone)}</td></tr>` : ""}
      <tr><td style="padding: 6px 0; color: #64748b;">Subject</td><td style="padding: 6px 0;">${esc(data.subject)}</td></tr>
    </table>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px;">
      <p style="margin: 0; white-space: pre-wrap; font-size: 14px; color: #1e293b;">${esc(data.message)}</p>
    </div>
    <p style="margin-top: 24px; color: #94a3b8; font-size: 12px;">Reply directly to this email to respond to the inquiry.</p>
  </div>
</div>`;

  const contactSubject = `Contact form: ${data.subject} — from ${data.name}`;
  await sendTracked({
    to: ADMIN_EMAIL,
    from: FROM,
    replyTo: data.email,
    subject: contactSubject,
    html,
    text: `New contact form submission\n\nName: ${data.name}\nEmail: ${data.email}${data.phone ? `\nPhone: ${data.phone}` : ""}\nSubject: ${data.subject}\n\nMessage:\n${data.message}`,
  }, { template: "contact_form" });
}
