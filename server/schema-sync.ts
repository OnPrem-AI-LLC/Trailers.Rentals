// Columns added after the database was first created.
//
// This deploy has no migration runner (drizzle-kit push was run by hand in the
// past), so a new column ships here and is added, idempotently, on every start
// before any query can touch it. Keep shared/schema.ts and this list in step;
// `npm run db:push` afterwards is a no-op for anything listed here.

import { doubleBookings } from "@shared/rental-rules";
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
  // 2026-12-23: which files staff have reviewed; the renter cannot remove those.
  "ALTER TABLE documents ADD COLUMN IF NOT EXISTS reviewed_at timestamp",
  // 2026-12-23: a return or notice the renter reports, a price that waits for a signature, when the first payment came in.
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS return_reported_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS return_reported_by varchar",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS notice_given_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS pending_monthly_rate integer",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS pending_service_plan_monthly integer",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS first_payment_at timestamp",
  // 2026-12-23: the reserve fee.
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS reserve_fee_amount integer",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS reserve_paid_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS reserved_until timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS reserve_intent_id text",
  // 2026-12-23: the hold behind it runs out, the first pickup, and a renter's request to cancel before it.
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS reserve_reminder_sent_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS reserve_lapsed_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS picked_up_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS cancel_requested_at timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS cancel_request_note text",
  // 2026-12-23: a reserve fee an admin decided to give back, until Stripe has sent it.
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS reserve_fee_refund_due_at timestamp",
  // 2026-12-23: an unpaid invoice, refunds and disputes, and Stripe events handled once.
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS payment_overdue_since timestamp",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS overdue_invoice_id text",
  "ALTER TABLE rentals ADD COLUMN IF NOT EXISTS overdue_amount integer",
  `CREATE TABLE IF NOT EXISTS rental_adjustments (
    id varchar PRIMARY KEY DEFAULT gen_random_uuid(), rental_id varchar NOT NULL, kind text NOT NULL, stripe_id text NOT NULL,
    charge_id text, payment_intent_id text, amount integer NOT NULL, part text NOT NULL, status text NOT NULL, reason text,
    created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`,
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_rental_adjustments_stripe_id ON rental_adjustments (stripe_id)",
  "CREATE INDEX IF NOT EXISTS idx_rental_adjustments_rental ON rental_adjustments (rental_id)",
  `CREATE TABLE IF NOT EXISTS processed_events (
    id text PRIMARY KEY, type text NOT NULL, claimed_at timestamp NOT NULL DEFAULT now(), processed_at timestamp)`,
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
  await ensureOneOpenRentalPerTrailer();
}

const OPEN_RENTAL_INDEX = "idx_rentals_one_active_per_trailer";

/**
 * One open rental per trailer, as in shared/schema.ts. rental-service.ts checks
 * it on every write; this index is the backstop. It cannot be created while two
 * open rentals share a trailer, so that is reported and the site starts without it.
 */
async function ensureOneOpenRentalPerTrailer(): Promise<void> {
  try {
    const { rows } = await pool.query<{ id: string; trailerId: string }>(
      `SELECT id, trailer_id AS "trailerId" FROM rentals WHERE status NOT IN ('completed', 'cancelled')`,
    );
    const twice = doubleBookings(rows);
    for (const { trailerId, rentalIds } of twice) {
      console.error(`[schema] ${OPEN_RENTAL_INDEX} NOT created: trailer ${trailerId} has ${rentalIds.length} open rentals (${rentalIds.join(", ")}). Cancel or complete all but one; the index is created on the next start.`);
    }
    if (twice.length) return;
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${OPEN_RENTAL_INDEX} ON rentals (trailer_id) WHERE status NOT IN ('completed', 'cancelled')`);
  } catch (err) {
    console.error(`[schema] ${OPEN_RENTAL_INDEX} could not be created, will retry on next start:`, err);
  }
}
