/** Which accounts may be replaced, removed or invited again, and where an invite leads. */

import type { User } from "./schema";

/** A sign-up nobody confirmed is removed this many days after its last confirmation link ran out. */
export const UNCONFIRMED_ACCOUNT_DAYS = 7;

/** What an account has on the site. Applications are matched by its email address. */
export interface AccountActivity {
  rentals: number;
  applications: number;
  documents: number;
}

type SignUp = Pick<User, "role" | "isActive" | "emailVerifiedAt" | "inviteToken" | "companyId">;

/**
 * A public sign-up whose address was never confirmed and that nothing hangs on.
 * Whoever signs up with the address again takes its place.
 */
export function isReplaceableSignUp(user: SignUp, activity: AccountActivity): boolean {
  return user.role === "renter" && user.isActive && !user.emailVerifiedAt && !user.inviteToken && !user.companyId
    && activity.rentals === 0 && activity.applications === 0 && activity.documents === 0;
}

/** How long a new sign-up is left alone, and how often one address can be signed up anew in a day. */
export const SIGN_UP_KEPT_MINUTES = 30;
export const SIGN_UPS_REPLACED_PER_DAY = 5;

/**
 * Anybody can type somebody else's address, so taking the place of an
 * unconfirmed sign-up must not become a way to keep its owner out: not while
 * they may still be opening their link, and not over and over. `replacedAt`:
 * when it happened to this account before.
 */
export function mayReplaceSignUpNow(user: Pick<User, "createdAt">, replacedAt: Date[], now: Date): boolean {
  const dayAgo = now.getTime() - 24 * 60 * 60 * 1000;
  return now.getTime() - user.createdAt.getTime() >= SIGN_UP_KEPT_MINUTES * 60 * 1000
    && replacedAt.filter((at) => at.getTime() > dayAgo).length < SIGN_UPS_REPLACED_PER_DAY;
}

/** Links that ran out before this are old enough to remove the account. */
export function signUpExpiryCutoff(now: Date): Date {
  return new Date(now.getTime() - UNCONFIRMED_ACCOUNT_DAYS * 24 * 60 * 60 * 1000);
}

/** An account that was never sent a link was never asked, so it does not expire. */
export function isExpiredSignUp(user: SignUp & Pick<User, "emailVerificationExpiry">, activity: AccountActivity, now: Date): boolean {
  return isReplaceableSignUp(user, activity) && !!user.emailVerificationExpiry && user.emailVerificationExpiry < signUpExpiryCutoff(now);
}

/** Until an invite is used, the password column holds something that is not a bcrypt hash. */
export function neverRegistered(user: Pick<User, "isActive" | "password">): boolean {
  return !user.isActive && !user.password.startsWith("$2");
}

/** The page an invite opens. */
export function invitePath(role: string, token: string): string {
  return role === "admin" ? `/register/admin/${token}` : `/register/${token}`;
}
