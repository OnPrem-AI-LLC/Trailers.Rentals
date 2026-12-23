/**
 * Whoever reads an admin's mailbox can reset that admin's password, and the
 * notices to admins carry applicants' details. So both must be at a domain the
 * business controls. deluxelogistics.com is NOT one: it belongs to somebody else.
 */
export const ADMIN_EMAIL_DOMAINS: readonly string[] = ["trailers.rentals", "getonprem.com"];

/** Exact domains only: a subdomain can be run by somebody else. */
export function isAllowedAdminEmail(email: string): boolean {
  const at = email.lastIndexOf("@");
  return at > 0 && ADMIN_EMAIL_DOMAINS.includes(email.slice(at + 1).trim().toLowerCase());
}

/** "trailers.rentals or getonprem.com" */
export const ADMIN_DOMAINS_TEXT = ADMIN_EMAIL_DOMAINS.join(" or ");
