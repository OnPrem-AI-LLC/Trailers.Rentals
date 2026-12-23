/** Admin endpoints for rentals, and for archiving and deleting applications. The rules are in rental-service.ts. */

import type { Express, Request, Response } from "express";
import { randomBytes } from "crypto";
import { z } from "zod";
import type { Rental, User } from "@shared/schema";
import { firstPaymentDueCents, formatCents } from "@shared/pricing";
import { NO_PENDING_PRICE, neverPickedUp, statusMoves, trailerIsOut } from "@shared/rental-rules";
import { formatUnitLabel } from "@shared/trailer-format";
import { requireAdmin } from "./auth";
import { buildAdminQueue } from "./admin-queue";
import { sendInviteEmail } from "./email-service";
import { presentDocument, presentRental, presentTrailer } from "./private-files";
import { flagDepositRefund, type Actor } from "./rental-closeout";
import {
  RefusedError, approveDocuments, cancelRental, cancelRentalAtPeriodEnd, clearCancelRequest, clearReturnReport, confirmReturn, createRentalForAdmin,
  deleteApplication, deleteRental, editRental, extendHold, isDeletable, lapseIfDue, moveStatus, pickupChange, retryCancelRefund, sendAgreement, sendPaymentLink,
  setApplicationArchived, setRentalArchived, settleBeforeClose, settleDeposit, startBillingAtPickup, undoPickup,
} from "./rental-service";
import { logAuditEvent } from "./audit-service";
import { storage, type UpdateRental } from "./storage";
import { stripeDashboardUrl } from "./stripeClient";

type AdminActor = Actor & { userId: string };

function actorOf(req: Request): AdminActor {
  return { userId: req.session.userId!, isAdminEntry: true, ipAddress: req.ip };
}

/** Turns what a handler throws into the answer, so each handler is only its own steps. */
function handle(fn: (req: Request, res: Response) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (err: unknown) {
      if (err instanceof RefusedError) return res.status(err.status).json({ message: err.message });
      if (err instanceof z.ZodError) return res.status(400).json({ message: err.errors[0]?.message ?? "Invalid input", errors: err.errors });
      console.error(`[admin] ${req.method} ${req.path}:`, err);
      return res.status(500).json({ message: "Internal server error" });
    }
  };
}

async function requireRental(id: string): Promise<Rental> {
  const rental = await storage.getRental(id);
  if (!rental) throw new RefusedError(404, "Rental not found");
  return rental;
}

/** Whether the company's renter can sign in yet, for the resend-invite button. */
export function accountState(user: User | undefined) {
  if (!user) return { state: "none" as const, inviteExpiresAt: null };
  if (user.isActive) return { state: "active" as const, inviteExpiresAt: null };
  return user.inviteToken
    ? { state: "invited" as const, inviteExpiresAt: user.inviteExpiry?.toISOString() ?? null }
    : { state: "deactivated" as const, inviteExpiresAt: null };
}

const cents = z.number().int().positive();
const reason = z.string().trim().min(3, "Give a reason").max(500);
const isoDate = z.string().datetime({ message: "Enter a valid date" }).transform((s) => new Date(s)).nullable();

export function registerAdminRentalRoutes(app: Express): void {
  app.get("/api/admin/queue", requireAdmin, handle(async (_req, res) => {
    res.json(await buildAdminQueue());
  }));

  // ── List and detail ───────────────────────────────────────────────────────

  // ?archived=only lists the archived ones, ?archived=all lists both
  app.get("/api/admin/rentals", requireAdmin, handle(async (req, res) => {
    const companyId = typeof req.query.companyId === "string" ? req.query.companyId : undefined;
    const { archived } = req.query;
    const rentals = (await storage.listRentals(companyId))
      .filter((r) => archived === "all" || !!r.archivedAt === (archived === "only"));
    res.json(await Promise.all(rentals.map(async (r) => {
      const [company, trailer] = await Promise.all([
        storage.getCompany(r.companyId).catch(() => null),
        storage.getTrailer(r.trailerId).catch(() => null),
      ]);
      return {
        ...presentRental(r),
        companyName: company?.name ?? "Unknown",
        companyEmail: company?.email ?? "",
        trailerVin: trailer?.vin ?? "Unknown",
        trailerName: formatUnitLabel(trailer),
      };
    })));
  }));

  app.get("/api/admin/rentals/:id", requireAdmin, handle(async (req, res) => {
    const rental = await lapseIfDue(await requireRental(req.params.id));
    const [company, trailer, docs, logs, deletable, renter, adjustments] = await Promise.all([
      storage.getCompany(rental.companyId).catch(() => null),
      storage.getTrailer(rental.trailerId).catch(() => null),
      storage.getDocuments(undefined, rental.id).catch(() => []),
      storage.getAuditLogs("rental", rental.id).catch(() => []),
      isDeletable(rental),
      storage.getRenterOfCompany(rental.companyId),
      storage.listRentalAdjustments(rental.id),
    ]);
    const link = (kind: string, id: string | null) => id && stripeDashboardUrl(`${kind}/${id}`);
    res.json({
      rental: presentRental(rental),
      company,
      trailer: trailer && presentTrailer(trailer),
      docs: docs.map(presentDocument),
      auditLogs: logs,
      deletable,
      adjustments: adjustments.reverse().map((a) => ({ ...a, link: a.kind === "dispute" ? link("disputes", a.stripeId) : link("payments", a.paymentIntentId ?? a.chargeId) })),
      account: { ...accountState(renter), userId: renter?.id ?? null },
      stripeLinks: {
        customer: link("customers", rental.stripeCustomerId),
        subscription: link("subscriptions", rental.stripeSubscriptionId),
        payment: link("payments", rental.stripeDepositIntentId),
        reserveFee: link("payments", rental.reserveFeeAmount != null ? rental.reserveIntentId : null),
        overdueInvoice: link("invoices", rental.overdueInvoiceId),
      },
    });
  }));

  // ── Create, edit, status ──────────────────────────────────────────────────

  const terms = {
    // Cents. Omitted: the trailer's list price. Any other rate needs a reason.
    monthlyRate: cents.optional(),
    rateReason: reason.optional(),
    // Cents per month for the Service Plan. Omitted: follows the application's request.
    servicePlanMonthly: z.number().int().min(0).max(1000000).optional(),
  };

  app.post("/api/admin/rentals", requireAdmin, handle(async (req, res) => {
    const input = z.object({ applicationId: z.string().optional(), trailerId: z.string(), companyId: z.string(), ...terms }).parse(req.body);
    res.status(201).json(presentRental(await createRentalForAdmin(input, actorOf(req))));
  }));

  const editSchema = z.object({
    agreementVersion: z.number().int(),
    trailerId: z.string().optional(),
    monthlyRate: cents.optional(),
    rateReason: reason.optional(),
    servicePlan: z.boolean().optional(),
    startDate: isoDate.optional(),
    pickupDate: isoDate.optional(),
    endDate: isoDate.optional(),
    note: z.string().trim().min(1).max(2000).optional(),
    prorate: z.boolean().optional(),
  }).strict();

  app.post("/api/admin/rentals/:id/edit", requireAdmin, handle(async (req, res) => {
    const { rental, ...result } = await editRental(req.params.id, editSchema.parse(req.body), actorOf(req));
    res.json({ rental: presentRental(rental), ...result });
  }));

  // Status only. Everything else about a rental is changed through /edit, and
  // cancelling through /cancel, so each has one path.
  const statusSchema = z.object({
    status: z.enum(["active", "active_in_use", "completed"], {
      errorMap: () => ({ message: "This status is not set by hand. Use Cancel to cancel a rental; signing and paying move it on by themselves." }),
    }),
    activationReason: reason.optional(),
  }).strict();

  app.patch("/api/admin/rentals/:id", requireAdmin, handle(async (req, res) => {
    const { status, activationReason } = statusSchema.parse(req.body);
    const actor = actorOf(req);
    const before = await requireRental(req.params.id);
    if (!statusMoves(before).includes(status)) {
      if (status === "completed" && neverPickedUp(before)) throw new RefusedError(409, "The trailer was never picked up. Cancel the rental instead: everything paid is refunded.");
      throw new RefusedError(400, `A rental that is ${before.status.replace(/_/g, " ")} cannot be set to ${status.replace(/_/g, " ")}.`);
    }

    const activating = before.status === "pending_payment";
    const unpaid = activating && !before.depositPaid;
    if (unpaid && !activationReason) {
      throw new RefusedError(400, "The first payment has not been received. Give a reason to activate this rental without it.");
    }
    // Completing a rental whose trailer is out says that it is back.
    if (status === "completed" && trailerIsOut(before)) {
      res.json(presentRental(await confirmReturn(before, actor)));
      return;
    }
    if (status === "completed") await settleBeforeClose(before, "admin set rental completed", actor);

    const change: UpdateRental = {
      status,
      // What a payment would have set: the QR tokens. The start date comes with the pickup.
      ...(activating ? {
        pickupToken: before.pickupToken ?? randomBytes(32).toString("hex"),
        returnToken: before.returnToken ?? randomBytes(32).toString("hex"),
      } : {}),
      // The pickup time is how the site knows who has the trailer, so moving a
      // rental in or out of "in use" by hand sets or clears it.
      ...(status === "active_in_use" ? pickupChange(before, new Date()) : {}),
      // Not picked up after all.
      ...(status === "active" && before.status === "active_in_use" ? await undoPickup(before, actor) : {}),
      ...(status === "completed" ? { agreementResignRequestedAt: null, cancelWhenBillingEnds: false, ...NO_PENDING_PRICE } : {}),
    };
    const rental = await moveStatus(before, change,
      activating ? { from: "available", to: "rented" } : status === "completed" ? { from: "rented", to: "maintenance" } : undefined);
    if (!rental) {
      throw new RefusedError(409, `This rental changed while you were working on it, so its status was not changed.${status === "completed" && before.stripeSubscriptionId ? " Its monthly billing has already been stopped." : ""} Reload the page and try again.`);
    }

    if (unpaid) {
      await logAuditEvent({
        req, userId: actor.userId, actionType: "rental_activated_without_deposit", entityType: "rental", entityId: rental.id,
        description: `Admin activated the rental before its first payment of ${formatCents(firstPaymentDueCents(rental))} was received. Reason: ${activationReason}`,
        metadata: { activationReason, amountOutstanding: firstPaymentDueCents(rental) },
        isAdminEntry: true,
      });
    }
    const fields = Object.keys(change).filter((f) => !f.endsWith("Token")) as (keyof UpdateRental)[];
    const pick = (r: Rental) => Object.fromEntries(fields.map((f) => [f, r[f] ?? null]));
    await logAuditEvent({
      req, userId: actor.userId, actionType: "rental_updated_by_admin", entityType: "rental", entityId: rental.id,
      description: `Admin changed the status from ${before.status} to ${status}${status === "active_in_use" && !before.depositPaid ? ". The first payment had not been received" : ""}`,
      metadata: { fields, before: pick(before), after: pick(rental) },
      isAdminEntry: true,
    });
    if (status === "completed") await flagDepositRefund(rental, actor);
    if (status === "active_in_use") await startBillingAtPickup(rental.id, actor);
    res.json(presentRental((await storage.getRental(rental.id)) ?? rental));
  }));

  // The trailer is back at the yard: closes the rental, stops billing, starts the deposit settlement.
  app.post("/api/admin/rentals/:id/confirm-return", requireAdmin, handle(async (req, res) => {
    res.json(presentRental(await confirmReturn(await requireRental(req.params.id), actorOf(req))));
  }));

  // The renter said it is back, and it is not.
  app.post("/api/admin/rentals/:id/clear-return-report", requireAdmin, handle(async (req, res) => {
    res.json(presentRental(await clearReturnReport(req.params.id, actorOf(req))));
  }));

  // ── Cancel, delete, archive ───────────────────────────────────────────────

  app.post("/api/admin/rentals/:id/cancel", requireAdmin, handle(async (req, res) => {
    const { when, archive, refundReserveFee, ...opts } = z.object({
      when: z.enum(["now", "period_end"]),
      reason,
      archive: z.boolean().optional(), // only with "now"
      refundReserveFee: z.boolean().optional(), // the same
    }).parse(req.body);
    const { rental, ...result } = when === "now"
      ? await cancelRental(req.params.id, { ...opts, archive, refundReserveFee }, actorOf(req))
      : await cancelRentalAtPeriodEnd(req.params.id, opts, actorOf(req));
    res.json({ rental: presentRental(rental), ...result });
  }));

  // After the refund of a cancellation before pickup failed.
  app.post("/api/admin/rentals/:id/retry-refund", requireAdmin, handle(async (req, res) => {
    const { rental, refund } = await retryCancelRefund(req.params.id, actorOf(req));
    if (refund.state !== "sent") throw new RefusedError(502, "Stripe did not make the refund. Refund it in the Stripe dashboard, or the way it was paid, and mark it settled here.");
    res.json({ rental: presentRental(rental), refund });
  }));

  app.post("/api/admin/rentals/:id/clear-cancel-request", requireAdmin, handle(async (req, res) => {
    res.json(presentRental(await clearCancelRequest(req.params.id, actorOf(req))));
  }));

  app.post("/api/admin/rentals/:id/extend-hold", requireAdmin, handle(async (req, res) => {
    const input = z.object({ hours: z.number().int().min(1).max(168), reason }).parse(req.body);
    const { rental, emailSent } = await extendHold(req.params.id, input, actorOf(req));
    res.json({ rental: presentRental(rental), emailSent });
  }));

  app.delete("/api/admin/rentals/:id", requireAdmin, handle(async (req, res) => {
    await deleteRental(req.params.id, actorOf(req));
    res.json({ success: true });
  }));

  app.post("/api/admin/rentals/:id/archive", requireAdmin, handle(async (req, res) => {
    res.json(presentRental(await setRentalArchived(req.params.id, true, actorOf(req))));
  }));

  app.post("/api/admin/rentals/:id/unarchive", requireAdmin, handle(async (req, res) => {
    res.json(presentRental(await setRentalArchived(req.params.id, false, actorOf(req))));
  }));

  app.post("/api/admin/rentals/:id/settle-deposit", requireAdmin, handle(async (req, res) => {
    const { note } = z.object({ note: z.string().trim().min(3, "Say what was done").max(500) }).parse(req.body);
    res.json(presentRental(await settleDeposit(req.params.id, note, actorOf(req))));
  }));

  // ── Emails sent again ─────────────────────────────────────────────────────

  const sendNow = (send: (rental: Rental, actor: Actor) => Promise<void>) => handle(async (req, res) => {
    const rental = await requireRental(req.params.id);
    try {
      await send(rental, actorOf(req));
    } catch (err) {
      if (err instanceof RefusedError) throw err;
      console.error(`[admin] email for rental ${rental.id} failed:`, err);
      throw new RefusedError(502, "The email could not be sent. The reason is in the email log.");
    }
    res.json({ success: true });
  });
  app.post("/api/admin/rentals/:id/send-agreement", requireAdmin, sendNow(sendAgreement));
  app.post("/api/admin/rentals/:id/send-payment-link", requireAdmin, sendNow(sendPaymentLink));

  // A new link each time: it works for 48 hours and the old one stops working.
  app.post("/api/admin/companies/:id/resend-invite", requireAdmin, handle(async (req, res) => {
    const company = await storage.getCompany(req.params.id);
    if (!company) throw new RefusedError(404, "Company not found");
    const renter = await storage.getRenterOfCompany(company.id);
    const { state } = accountState(renter);
    if (!renter || state === "none") throw new RefusedError(409, "This company has no account to invite. Approve its application first.");
    if (state === "active") throw new RefusedError(409, `${renter.username} already has an account and can sign in.`);
    if (state === "deactivated") throw new RefusedError(409, `The account for ${renter.username} was deactivated. Reactivate it under Users.`);

    const inviteToken = randomBytes(32).toString("hex");
    await storage.updateUser(renter.id, { inviteToken, inviteExpiry: new Date(Date.now() + 48 * 60 * 60 * 1000) });
    const application = (await storage.listRentalApplicationsByEmail(renter.username)).find((a) => a.companyId === company.id);
    await logAuditEvent({
      req, userId: req.session.userId!, actionType: "invite_resent", entityType: "company", entityId: company.id,
      description: `New account invite sent to ${renter.username}`,
      isAdminEntry: true,
    });
    try {
      await sendInviteEmail(renter.username, company.ownerName, inviteToken, {
        applicationId: application?.id,
        received: (await storage.getDocuments(company.id)).filter((d) => !d.isAdminOnly).map((d) => d.type),
      });
    } catch (err) {
      console.error(`[admin] invite email for company ${company.id} failed:`, err);
      throw new RefusedError(502, "The email could not be sent. The reason is in the email log.");
    }
    res.json({ success: true, email: renter.username });
  }));

  // ── Applications ──────────────────────────────────────────────────────────

  app.post("/api/admin/applications/:id/approve-documents", requireAdmin, handle(async (req, res) => {
    const input = z.object({
      docsSubmittedAt: z.string().datetime().transform((s) => new Date(s)),
      trailerId: z.string().optional(),
      ...terms,
    }).parse(req.body);
    const { rental, ...result } = await approveDocuments(req.params.id, input, actorOf(req));
    res.json({ rental: presentRental(rental), ...result });
  }));

  app.delete("/api/admin/applications/:id", requireAdmin, handle(async (req, res) => {
    await deleteApplication(req.params.id, actorOf(req));
    res.json({ success: true });
  }));

  app.post("/api/admin/applications/:id/archive", requireAdmin, handle(async (req, res) => {
    res.json(await setApplicationArchived(req.params.id, true, actorOf(req)));
  }));

  app.post("/api/admin/applications/:id/unarchive", requireAdmin, handle(async (req, res) => {
    res.json(await setApplicationArchived(req.params.id, false, actorOf(req)));
  }));
}
