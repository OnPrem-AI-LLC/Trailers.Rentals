/** Invites, sign-ups nobody confirmed, and the check on who can receive an admin's email. */

import { randomBytes } from "crypto";
import { ADMIN_DOMAINS_TEXT, isAllowedAdminEmail } from "@shared/admin-email";
import { isExpiredSignUp, signUpExpiryCutoff } from "@shared/account-rules";
import type { User } from "@shared/schema";
import { logAuditEvent } from "./audit-service";
import { endUserSessions } from "./auth";
import { ADMIN_NOTICE_ADDRESS, emailConfigured, inviteUrl, sendAdminSetupEmail, sendInviteEmail } from "./email-service";
import { storage } from "./storage";

/**
 * For an email that follows something already saved: whether it went out. The
 * reason is in the email log. Without a Resend key nothing goes out.
 */
export async function emailed(what: string, sending: Promise<void>): Promise<boolean> {
  try {
    await sending;
    return emailConfigured();
  } catch (err) {
    console.warn(`[email] ${what} send failed:`, err);
    return false;
  }
}

const HOUR = 60 * 60 * 1000;

/** An invite that follows an approval works for 48 hours, one from the Users page for 7 days. */
export function newInvite(companyId: string | null): { inviteToken: string; inviteExpiry: Date } {
  return { inviteToken: randomBytes(32).toString("hex"), inviteExpiry: new Date(Date.now() + (companyId ? 48 : 7 * 24) * HOUR) };
}

export interface InviteResult {
  emailSent: boolean;
  /** Only when the email did not go out, for the admin to pass on. Never log it: it opens the account. */
  inviteLink?: string;
}

/** Email an invited account its link, as it is on the account now. */
export async function sendInvite(user: User): Promise<InviteResult> {
  const token = user.inviteToken!;
  const expiresAt = user.inviteExpiry ?? undefined;
  let sending: Promise<void>;
  if (user.role === "admin") {
    sending = sendAdminSetupEmail({ email: user.username, firstName: user.firstName, inviteToken: token, expiresAt });
  } else {
    const [company, documents, applications] = user.companyId
      ? await Promise.all([storage.getCompany(user.companyId), storage.getDocuments(user.companyId), storage.listRentalApplicationsByEmail(user.username)])
      : [undefined, [], []];
    sending = sendInviteEmail(user.username, `${user.firstName} ${user.lastName}`.trim(), token, {
      approved: !!user.companyId,
      applicationId: applications.find((a) => a.companyId === user.companyId)?.id,
      received: documents.filter((d) => !d.isAdminOnly).map((d) => d.type),
      mcNumber: company?.mcNumber,
      expiresAt,
    });
  }
  const emailSent = await emailed("invite", sending);
  return emailSent ? { emailSent } : { emailSent, inviteLink: inviteUrl(user.role, token) };
}

/** A new link, which ends the old one. */
export async function renewInvite(user: User): Promise<InviteResult> {
  const updated = await storage.updateUser(user.id, newInvite(user.companyId));
  return sendInvite(updated!);
}

/**
 * Free the addresses of sign-ups nobody confirmed. Accounts that have anything
 * on the site stay (shared/account-rules.ts).
 */
export async function expireUnconfirmedAccounts(now = new Date()): Promise<number> {
  const cutoff = signUpExpiryCutoff(now);
  let removed = 0;
  for (const user of await storage.listUnconfirmedSignUps(cutoff)) {
    if (!isExpiredSignUp(user, await storage.getAccountActivity(user), now)) continue;
    if (!(await storage.deleteUnconfirmedSignUp(user.id, cutoff))) continue;
    await endUserSessions(user.id);
    removed++;
    await logAuditEvent({
      actionType: "unconfirmed_account_expired",
      entityType: "user",
      entityId: user.id,
      description: `Account for ${user.username} removed: the email address was never confirmed and nothing was on the account`,
      metadata: { email: user.username, createdAt: user.createdAt },
    });
  }
  if (removed) console.log(`[accounts] removed ${removed} sign-up${removed === 1 ? "" : "s"} nobody confirmed`);
  return removed;
}

/** Said on every start until it is put right. Changes nothing. */
export async function warnAboutAdminEmails(): Promise<void> {
  const problems: string[] = [];
  const adminEmail = process.env.ADMIN_EMAIL?.trim();
  if (adminEmail && !isAllowedAdminEmail(adminEmail)) problems.push(`ADMIN_EMAIL is ${adminEmail}.`);
  const notices = ADMIN_NOTICE_ADDRESS.match(/<([^<>]+)>\s*$/)?.[1] ?? ADMIN_NOTICE_ADDRESS;
  if (!isAllowedAdminEmail(notices)) problems.push(`Admin notices, with applicants' details, go to ${notices} (ADMIN_NOTIFY_EMAIL, or else ADMIN_EMAIL).`);
  try {
    for (const u of await storage.listUsers("admin")) {
      if ((u.isActive || u.inviteToken) && !isAllowedAdminEmail(u.username)) problems.push(`${u.username} is an admin account${u.isActive ? "" : " (invited)"}. Its password cannot be reset by email. Deactivate it under Users if it should not be there.`);
    }
  } catch (err) {
    console.error("[security] could not check the admin accounts:", err);
  }
  if (!problems.length) return;
  const line = "!".repeat(78);
  console.error([line, `[security] WARNING: admin email outside ${ADMIN_DOMAINS_TEXT}.`, "Whoever reads such a mailbox gets what is sent to it. Use an address the business controls.", ...problems.map((p) => `  - ${p}`), line].join("\n"));
}
