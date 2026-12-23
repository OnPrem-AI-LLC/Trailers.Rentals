import bcrypt from "bcrypt";
import { logAuditEvent } from "./audit-service";
import { endUserSessions } from "./auth";
import { storage } from "./storage";

/**
 * The first admin, from ADMIN_EMAIL and ADMIN_PASSWORD. An account that exists is
 * left as it is, unless ADMIN_PASSWORD_RESET=true: then the ADMIN_EMAIL admin gets
 * ADMIN_PASSWORD again. That is the way back in that needs the server and not a
 * mailbox; take the variable away once signed in.
 */
export async function seedAdminUser() {
  const email = process.env.ADMIN_EMAIL?.trim();
  const password = process.env.ADMIN_PASSWORD;

  if (!email || !password) {
    console.warn(
      "[seed] ADMIN_EMAIL and ADMIN_PASSWORD env vars are not set. " +
      "Skipping admin seed. Set these env vars to create an admin account."
    );
    return;
  }

  try {
    const existing = await storage.getUserByEmail(email);
    if (existing) {
      if (existing.role !== "admin") {
        console.error(`[seed] NO ADMIN CREATED: ${email} (ADMIN_EMAIL) already has a renter account. Use another address.`);
      } else if (process.env.ADMIN_PASSWORD_RESET === "true") {
        if (existing.isActive && await bcrypt.compare(password, existing.password)) return;
        await storage.updateUser(existing.id, {
          password: await bcrypt.hash(password, 10), isActive: true, inviteToken: null, inviteExpiry: null, passwordResetToken: null, passwordResetExpiry: null,
        });
        await endUserSessions(existing.id);
        console.warn(`[seed] Password of ${email} set to ADMIN_PASSWORD. Remove ADMIN_PASSWORD_RESET now.`);
        await logAuditEvent({
          actionType: "admin_password_set_from_server", entityType: "user", entityId: existing.id,
          description: `Password of ${email} set from the server settings (ADMIN_PASSWORD_RESET)`, isAdminEntry: true,
        });
      } else if (!existing.isActive) {
        console.warn(`[seed] The ADMIN_EMAIL account ${email} is not active and was left that way.`);
      }
      return;
    }

    const hashed = await bcrypt.hash(password, 10);
    await storage.createUser({
      username: email,
      password: hashed,
      firstName: "Deluxe",
      lastName: "Admin",
      role: "admin",
      isActive: true,
      emailVerifiedAt: new Date(),
    });
    console.log(`[seed] Admin user created: ${email}`);
  } catch (err) {
    console.error("[seed] Failed to seed admin user:", err);
  }
}
