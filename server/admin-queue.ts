/**
 * The "Waiting on you" list on the admin home page: everything that stays
 * where it is until somebody does something. Archived rentals are left out,
 * except where money or a trailer is still outstanding.
 */

import type { Company, Rental, RentalApplication, TrailerWithPhotos } from "@shared/schema";
import { rentalReasons, type RentalReason } from "@shared/rental-queue";
import { disputeNeedsAnswer } from "@shared/refund-rules";
import { AWAITING_PICKUP_LABEL } from "@shared/rental-rules";
import { hasNoRental } from "@shared/renter-progress";
import { formatUnitLabel } from "@shared/trailer-format";
import { lapseIfDue } from "./rental-service";
import { storage } from "./storage";

export interface QueueItem {
  id: string;
  label: string;
  detail: string;
  href: string;
  /** Opens the rental with its Cancel dialog: the renter holds the trailer and has not paid. */
  cancelHref?: string;
  /** ISO time it has been waiting since, or for `ending` and `reserved` the date it ends. */
  date: string | null;
}

export interface QueueGroup {
  key: "applications" | "documents" | "no_rental" | "disputes" | RentalReason;
  title: string;
  /** What the date on each item means. */
  dateLabel: "since" | "ends";
  items: QueueItem[];
}

const RENTAL_GROUPS: { key: RentalReason; title: string }[] = [
  { key: "payment_overdue", title: "Payment overdue" },
  { key: "cancel_requested", title: "Renter asked to cancel before pickup" },
  { key: "return_reported", title: "Renter says trailer is back: confirm at the yard" },
  { key: "notice", title: "Renter gave notice" },
  { key: "agreement_not_sent", title: "Agreement not sent yet" },
  { key: "unsigned", title: "Agreement sent, not signed" },
  { key: "unpaid", title: "Signed, first payment not made" },
  { key: "reserved", title: "Reserved, rest of the first payment not made" },
  { key: "reserve_ended", title: "Reservation ended, still open" },
  { key: "active_unpaid", title: "Active, first payment not made" },
  { key: "pickup", title: AWAITING_PICKUP_LABEL },
  { key: "pickup_unrecorded", title: "Paid and started, no pickup on file: is the trailer out?" },
  { key: "ending", title: "Rentals ending soon" },
  { key: "not_returned", title: "Cancelled, trailer not returned" },
  { key: "deposit", title: "Deposits to settle" },
  { key: "reserve_fee_refund", title: "Reserve fees to refund" },
  { key: "no_billing", title: "Active without monthly billing" },
  { key: "resign", title: "Changed agreement not signed" },
];

/** These hold a trailer off the site with nothing paid for it, or nothing any more, until an admin cancels. */
const FREE_HOLDS: readonly RentalReason[] = ["unsigned", "unpaid", "reserve_ended"];

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

export async function buildAdminQueue(now = new Date()): Promise<QueueGroup[]> {
  const [applications, waitingCompanies, listed, trailers, adjustments] = await Promise.all([
    storage.listRentalApplications(), storage.listCompaniesAwaitingReview(), storage.listRentals(), storage.getTrailers(), storage.listRentalAdjustments(),
  ]);
  const rentals = await Promise.all(listed.map((r) => lapseIfDue(r, now)));
  const trailerById = new Map(trailers.map((t) => [t.id, t]));
  const groups: QueueGroup[] = [
    { key: "applications", title: "New applications", dateLabel: "since", items: await applicationItems(applications, trailerById) },
    { key: "documents", title: "Documents to review", dateLabel: "since", items: documentItems(waitingCompanies, applications) },
    { key: "no_rental", title: "Approved, rental not created", dateLabel: "since", items: await noRentalItems(applications, rentals, trailerById) },
  ];

  const names = new Map<string, string>();
  await Promise.all(Array.from(new Set(rentals.map((r) => r.companyId))).map(async (id) => {
    names.set(id, (await storage.getCompany(id))?.name ?? "Unknown company");
  }));
  const rentalItem = (r: Rental, date: Date | null): QueueItem => ({
    id: r.id,
    label: names.get(r.companyId)!,
    detail: `${formatUnitLabel(trailerById.get(r.trailerId))} · #${r.id.slice(-8).toUpperCase()}`,
    href: `/admin/rentals/${r.id}`,
    date: iso(date),
  });
  const disputes = adjustments.filter((a) => a.kind === "dispute" && disputeNeedsAnswer(a.status)).flatMap((a) => {
    const rental = rentals.find((r) => r.id === a.rentalId);
    return rental ? [{ ...rentalItem(rental, a.createdAt), id: a.id }] : [];
  });
  groups.push({ key: "disputes", title: "Disputed payments to answer in Stripe", dateLabel: "since", items: oldestFirst(disputes) });
  for (const { key, title } of RENTAL_GROUPS) {
    const items = rentals.flatMap((r) => rentalReasons(r, now).filter((x) => x.reason === key).map(({ date }) => ({
      ...rentalItem(r, date), ...(FREE_HOLDS.includes(key) ? { cancelHref: `/admin/rentals/${r.id}?cancel` } : {}),
    })));
    groups.push({ key, title, dateLabel: key === "ending" || key === "reserved" ? "ends" : "since", items: oldestFirst(items) });
  }
  return groups;
}

function oldestFirst(items: QueueItem[]): QueueItem[] {
  return items.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
}

async function applicationItems(applications: RentalApplication[], trailerById: Map<string, TrailerWithPhotos>): Promise<QueueItem[]> {
  const item = (a: RentalApplication, detail: string, date: Date): QueueItem => ({ id: a.id, label: a.companyName, detail, href: `/admin/requests/${a.id}`, date: iso(date) });
  const items = await Promise.all(applications.map(async (a) => {
    if (a.archivedAt) return null;
    if (a.status === "pending") return item(a, formatUnitLabel(trailerById.get(a.trailerId)), a.createdAt);
    if (a.status !== "needs_info") return null;
    // A reply does not change the status, so the newest message says whose turn it is.
    const [newest] = await storage.getAdminNotes("rental_application", a.id).then((notes) => notes.filter((n) => n.isShared));
    return newest?.body.startsWith("[Renter Reply]") ? item(a, "Answered your questions", newest.createdAt) : null;
  }));
  return oldestFirst(items.filter((i): i is QueueItem => !!i));
}

/**
 * Applications whose renter is told "we are preparing your agreement": approved,
 * documents reviewed, no rental. A cancelled rental counts as one; the renter is
 * not waiting for another.
 */
async function noRentalItems(applications: RentalApplication[], rentals: Rental[], trailerById: Map<string, TrailerWithPhotos>): Promise<QueueItem[]> {
  const items = await Promise.all(applications.map(async (a): Promise<QueueItem | null> => {
    if (a.archivedAt || a.status !== "approved" || !a.companyId) return null;
    if (!hasNoRental(a, rentals.filter((r) => r.companyId === a.companyId))) return null;
    if ((await storage.getCompany(a.companyId))?.docsStatus !== "reviewed") return null;
    return { id: a.id, label: a.companyName, detail: formatUnitLabel(trailerById.get(a.trailerId)), href: `/admin/requests/${a.id}`, date: iso(a.createdAt) };
  }));
  return oldestFirst(items.filter((i): i is QueueItem => !!i));
}

/** Documents belong to a company, which has no page of its own; its newest approved application shows them. */
function documentItems(waiting: Company[], applications: RentalApplication[]): QueueItem[] {
  return waiting.map((c) => {
    const own = applications.filter((a) => a.companyId === c.id && a.status === "approved");
    const target = own.find((a) => !a.archivedAt) ?? own[0];
    return {
      id: c.id,
      label: c.name,
      detail: "Submitted for review",
      href: target ? `/admin/requests/${target.id}` : "/admin/requests",
      date: iso(c.docsSubmittedAt),
    };
  });
}
