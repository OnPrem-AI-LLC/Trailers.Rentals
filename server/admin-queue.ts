/**
 * The "Waiting on you" list on the admin home page: everything that stays
 * where it is until somebody does something. Archived rentals are left out,
 * except where money or a trailer is still outstanding.
 */

import type { Company, RentalApplication, TrailerWithPhotos } from "@shared/schema";
import { rentalReasons, type RentalReason } from "@shared/rental-queue";
import { formatTrailerName } from "@shared/trailer-format";
import { storage } from "./storage";

export interface QueueItem {
  id: string;
  label: string;
  detail: string;
  href: string;
  /** ISO time it has been waiting since, or for `ending` the date it ends. */
  date: string | null;
}

export interface QueueGroup {
  key: "applications" | "documents" | RentalReason;
  title: string;
  /** What the date on each item means. */
  dateLabel: "since" | "ends";
  items: QueueItem[];
}

const RENTAL_GROUPS: { key: RentalReason; title: string }[] = [
  { key: "agreement_not_sent", title: "Agreement not sent yet" },
  { key: "unpaid", title: "Signed, first payment not made" },
  { key: "ending", title: "Rentals ending soon" },
  { key: "not_returned", title: "Cancelled, trailer not returned" },
  { key: "deposit", title: "Deposits to settle" },
  { key: "no_billing", title: "Active without monthly billing" },
  { key: "resign", title: "Changed agreement not signed" },
];

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

export async function buildAdminQueue(now = new Date()): Promise<QueueGroup[]> {
  const [applications, waitingCompanies, rentals, trailers] = await Promise.all([
    storage.listRentalApplications(), storage.listCompaniesAwaitingReview(), storage.listRentals(), storage.getTrailers(),
  ]);
  const trailerById = new Map(trailers.map((t) => [t.id, t]));
  const groups: QueueGroup[] = [
    { key: "applications", title: "New applications", dateLabel: "since", items: await applicationItems(applications, trailerById) },
    { key: "documents", title: "Documents to review", dateLabel: "since", items: documentItems(waitingCompanies, applications) },
  ];

  const names = new Map<string, string>();
  await Promise.all(Array.from(new Set(rentals.map((r) => r.companyId))).map(async (id) => {
    names.set(id, (await storage.getCompany(id))?.name ?? "Unknown company");
  }));
  for (const { key, title } of RENTAL_GROUPS) {
    const items = rentals.flatMap((r) => rentalReasons(r, now).filter((x) => x.reason === key).map(({ date }) => ({
      id: r.id,
      label: names.get(r.companyId)!,
      detail: `${nameOf(trailerById.get(r.trailerId))} · #${r.id.slice(-8).toUpperCase()}`,
      href: `/admin/rentals/${r.id}`,
      date: iso(date),
    })));
    groups.push({ key, title, dateLabel: key === "ending" ? "ends" : "since", items: oldestFirst(items) });
  }
  return groups;
}

function nameOf(trailer: TrailerWithPhotos | undefined): string {
  if (!trailer) return "Trailer";
  return `${formatTrailerName(trailer)}${trailer.unitNumber ? `, unit ${trailer.unitNumber}` : ""}`;
}

function oldestFirst(items: QueueItem[]): QueueItem[] {
  return items.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
}

async function applicationItems(applications: RentalApplication[], trailerById: Map<string, TrailerWithPhotos>): Promise<QueueItem[]> {
  const item = (a: RentalApplication, detail: string, date: Date): QueueItem => ({ id: a.id, label: a.companyName, detail, href: `/admin/requests/${a.id}`, date: iso(date) });
  const items = await Promise.all(applications.map(async (a) => {
    if (a.archivedAt) return null;
    if (a.status === "pending") return item(a, nameOf(trailerById.get(a.trailerId)), a.createdAt);
    if (a.status !== "needs_info") return null;
    // A reply does not change the status, so the newest message says whose turn it is.
    const [newest] = await storage.getAdminNotes("rental_application", a.id).then((notes) => notes.filter((n) => n.isShared));
    return newest?.body.startsWith("[Renter Reply]") ? item(a, "Answered your questions", newest.createdAt) : null;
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
