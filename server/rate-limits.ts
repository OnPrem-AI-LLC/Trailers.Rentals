/**
 * Every request limit on the site. Counters are in memory: they reset on a
 * deploy and are per server instance.
 *
 * Applied after the session middleware, because the signed-in areas are counted
 * per user (an office shares one IP). Passwords, invites and public forms are
 * counted per IP even when signed in, so making accounts buys no more tries.
 * The Stripe webhook is registered before all of this and is never limited.
 */

import type { Express, Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const byIp = (req: Request) => ipKeyGenerator(req.ip ?? "");
const byUser = (req: Request) => req.session?.userId ?? byIp(req);

function limiter(windowMs: number, max: number, message: string | { message: string }, keyGenerator = byIp) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message,
    keyGenerator,
  });
}

const ATTEMPTS = { message: "Too many attempts. Please try again later." };
const SUBMISSIONS = { message: "Too many submissions. Please try again later." };
const REQUESTS = { message: "Too many requests. Please try again in a few minutes." };

export function applyRateLimits(app: Express): void {
  // Passwords: one shared count across these four.
  app.use(
    ["/api/auth/login", "/api/auth/signup", "/api/auth/forgot-password", "/api/auth/reset-password"],
    limiter(15 * MINUTE, 10, ATTEMPTS),
  );
  // Invite links, and the accounts they open.
  app.use(
    ["/api/invite", "/api/admin-invite", "/api/auth/register-invite", "/api/auth/admin-activate"],
    limiter(15 * MINUTE, 20, ATTEMPTS),
  );

  app.use(["/api/auth/verify-email", "/api/auth/resend-verification"], limiter(HOUR, 10, ATTEMPTS));

  // Public forms. Each has its own count, so replying to a question about an
  // application never uses up the allowance for sending one.
  app.post("/api/applications", limiter(HOUR, 10, SUBMISSIONS));
  app.use("/api/applications/respond", limiter(HOUR, 60, SUBMISSIONS));
  app.use("/api/driver-applications", limiter(HOUR, 10, SUBMISSIONS));
  app.use("/api/contact", limiter(HOUR, 10, SUBMISSIONS));

  app.use("/api/admin", limiter(15 * MINUTE, 600, REQUESTS, byUser));
  app.use("/api/stripe", limiter(15 * MINUTE, 60, REQUESTS, byUser));
  app.use(["/api/pickup", "/api/return"], limiter(15 * MINUTE, 60, REQUESTS, byUser));
  // These email the admin or ask Stripe on every call, so they have their own.
  app.use(["/api/documents", "/api/agreements"], limiter(15 * MINUTE, 60, REQUESTS, byUser));
  app.use(["/api/rentals/:id/invoices", "/api/rentals/:id/overdue-invoice"], limiter(15 * MINUTE, 60, REQUESTS, byUser));
  app.post(["/api/rentals/:id/engine-hours", "/api/rentals/:id/cancel-subscription", "/api/rentals/:id/cancel-request"], limiter(15 * MINUTE, 20, REQUESTS, byUser));
  // An open message thread asks again every 30 seconds.
  app.use("/api/rentals", limiter(15 * MINUTE, 300, REQUESTS, byUser));
  app.use("/api/files", limiter(15 * MINUTE, 300, REQUESTS, byUser));
  app.post(
    ["/api/documents/upload", "/api/admin/upload", "/api/admin/companies/:id/documents", "/api/pickup/:token/photos"],
    limiter(HOUR, 40, { message: "Too many uploads. Please try again later." }, byUser),
  );

  // Unsubscribe is public and must keep working for every recipient (CAN-SPAM),
  // and mail providers send RFC 8058 one-click POSTs from shared egress IPs, so
  // this limit is deliberately loose: it only stops a flood.
  app.use("/unsubscribe", limiter(15 * MINUTE, 120, REQUESTS.message));
}
