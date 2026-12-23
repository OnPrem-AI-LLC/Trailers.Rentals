import { type Request, type Response, type NextFunction } from "express";
import type { User } from "@shared/schema";
import { pool } from "./db";
import { storage } from "./storage";

declare module "express-session" {
  interface SessionData {
    userId: string;
    userRole: string;
  }
}

/**
 * The signed-in user as the database has them now, or null. A session outlives
 * changes to the account, so a deactivated or deleted user is signed out here
 * and the role is taken from the row, not from the session.
 */
export async function sessionUser(req: Request, res: Response): Promise<User | null> {
  if (!req.session?.userId) return null;
  const user = await storage.getUser(req.session.userId);
  if (!user || !user.isActive) {
    await new Promise<void>((resolve) => req.session.destroy(() => resolve()));
    res.clearCookie("connect.sid");
    return null;
  }
  if (req.session.userRole !== user.role) req.session.userRole = user.role;
  return user;
}

/** Sign a user out everywhere. */
export async function endUserSessions(userId: string): Promise<void> {
  await pool.query(`DELETE FROM "session" WHERE sess->>'userId' = $1`, [userId]);
}

/**
 * Whether this user may see a company's rentals, documents and photos. A
 * renter must have proved their email first, and both ids must be set.
 */
export function canSeeCompany(user: User, companyId: string | null): boolean {
  if (user.role === "admin") return true;
  return !!user.emailVerifiedAt && !!companyId && user.companyId === companyId;
}

function requireUser({ role, allowUnverified = false }: { role?: "admin" | "renter"; allowUnverified?: boolean } = {}) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = await sessionUser(req, res);
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      if (role && user.role !== role) return res.status(403).json({ message: "Forbidden" });
      if (user.role === "renter" && !user.emailVerifiedAt && !allowUnverified) {
        return res.status(403).json({ message: "Confirm your email address first. You can get a new link from your dashboard." });
      }
      next();
    } catch (err) {
      // Not a 401: a database error must not look like being signed out.
      console.error("[auth] could not load the signed-in user:", err);
      return res.status(500).json({ message: "Internal server error" });
    }
  };
}

export const requireAuth = requireUser();
export const requireAdmin = requireUser({ role: "admin" });
export const requireRenter = requireUser({ role: "renter" });
/** Signed in, but the email may still be unconfirmed: such a renter gets no company data. */
export const requireSignedIn = requireUser({ allowUnverified: true });
export const requireRenterAnyEmail = requireUser({ role: "renter", allowUnverified: true });
