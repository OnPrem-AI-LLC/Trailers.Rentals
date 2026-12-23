// Columns added after the database was first created.
//
// This deploy has no migration runner (drizzle-kit push was run by hand in the
// past), so a new column ships here and is added, idempotently, on every start
// before any query can touch it. Keep shared/schema.ts and this list in step;
// `npm run db:push` afterwards is a no-op for anything listed here.

import { pool } from "./db";

const STATEMENTS = [
  // 2026-11-05: the optional Service Plan, chosen on the application and billed with rent.
  "ALTER TABLE rental_applications ADD COLUMN IF NOT EXISTS service_plan boolean NOT NULL DEFAULT false",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS service_plan_monthly integer NOT NULL DEFAULT 0",
  // 2026-12-18: document submission-for-review lifecycle on companies.
  "ALTER TABLE companies ADD COLUMN IF NOT EXISTS docs_status text NOT NULL DEFAULT 'not_submitted'",
  "ALTER TABLE companies ADD COLUMN IF NOT EXISTS docs_submitted_at timestamp",
  // 2026-12-22: what the first payment collected; the refund flag reads deposit_amount.
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS deposit_amount integer",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS first_payment_amount integer",
  // 2026-12-22: proof that the account holder controls the email address.
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamp",
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verification_token varchar",
  "ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verification_expiry timestamp",
  // 2026-12-22: admin notes are internal unless marked as shared with the renter.
  "ALTER TABLE admin_notes ADD COLUMN IF NOT EXISTS is_shared boolean NOT NULL DEFAULT false",
  // 2026-12-22: editing, cancelling and archiving rentals from the admin panel.
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS agreement_version integer NOT NULL DEFAULT 1",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS agreement_sent_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS agreement_resign_requested_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS trailer_swapped_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS cancelled_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS cancel_reason text",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS cancel_when_billing_ends boolean NOT NULL DEFAULT false",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS deposit_settled_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS archived_at timestamp",
  "ALTER TABLE rental_applications ADD COLUMN IF NOT EXISTS archived_at timestamp",
  // 2026-12-23: certificates attached to an application, before there is a company.
  "ALTER TABLE documents ADD COLUMN IF NOT EXISTS application_id varchar",
];

export async function ensureSchema(): Promise<void> {
  for (const statement of STATEMENTS) {
    try {
      await pool.query(statement);
    } catch (err) {
      // Logged, not fatal: the public listings do not touch these tables, and
      // a crash loop here would take them down too.
      console.error(`[schema] statement failed, will retry on next start: ${statement}`, err);
    }
  }
}
