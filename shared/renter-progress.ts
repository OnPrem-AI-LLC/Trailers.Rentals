/**
 * Where a renter stands and the one thing to do next. The step tracker, the
 * application cards and the outstanding list on the dashboard all read this,
 * so they cannot disagree.
 */

import { COMPANY, PHONE_HREF, YARD, yardClock } from "./constants";
import { docList, missingDocs } from "./documents";
import { awaitingPickup, beforePickup, isClosed, isLive, needsNewSignature, owesFirstPayment } from "./rental-rules";
import { FIRST_PERIOD_DAYS } from "./renewal";
import type { Rental } from "./schema";

export const RENTER_STEPS = ["Application", "Documents", "Agreement", "First payment", "Pickup"] as const;

/** Where the documents card is on the dashboard. */
export const DOCUMENTS_ANCHOR = "documents";
export const rentalAnchor = (id: string) => `rental-${id}`;

export interface NextAction {
  label: string;
  /** A path of this site, an #anchor on the dashboard, a mailto: or tel: link, or "submit-documents", which the dashboard does in place. */
  to: string;
  /** A second way to do the same thing, offered beside it. */
  or?: NextAction;
}

type When = Date | string;

export interface ProgressApplication {
  id: string;
  status: string;
  createdAt: When;
  /** Set while we wait for the renter's answer to our questions. */
  replyPath?: string | null;
}

export type ProgressRental = Pick<Rental, "id" | "applicationId" | "status" | "depositPaid" | "stripeSubscriptionId"> & {
  /** Set at pickup. Monthly billing cannot be set up before it. */
  startDate: When | null;
  createdAt: When;
  agreementResignRequestedAt: When | null;
  subscriptionEndsAt?: When | null;
  paymentOverdueSince?: When | null;
  reservedUntil?: When | null;
  reserveLapsedAt?: When | null;
  pickedUpAt?: When | null;
  pickupConfirmedAt?: When | null;
  cancelRequestedAt?: When | null;
};

export interface RenterState {
  hasCompany: boolean;
  docsStatus: string;
  /** The company's. With one, the certificate of authority is needed too. */
  mcNumber: string | null;
  docTypes: string[];
  applications: ProgressApplication[];
  rentals: ProgressRental[];
}

export interface Stage {
  /** 1 to 5; null when there is no step to be on. */
  step: number | null;
  text: string;
  action: NextAction | null;
}

export interface RenterProgress extends Stage {
  /** Other things we need, most urgent first. */
  outstanding: NextAction[];
}

const at = (d: When) => new Date(d).getTime();
const newestFirst = <T extends { createdAt: When }>(items: T[]) => [...items].sort((a, b) => at(b.createdAt) - at(a.createdAt));
const isOpen = (r: ProgressRental) => !isClosed(r);

/** The rental that came of an application: an open one if there is one, else the newest. */
export function rentalOf<R extends ProgressRental>(applicationId: string, rentals: R[]): R | undefined {
  const own = newestFirst(rentals.filter((r) => r.applicationId === applicationId));
  return own.find(isOpen) ?? own[0];
}

/** By phone when the yard has a number on file, else by email. */
function pickupAction(): NextAction {
  const email = { label: "Email us about pickup", to: `mailto:${COMPANY.email}` };
  return PHONE_HREF ? { label: "Call the yard to set pickup", to: PHONE_HREF, or: email } : email;
}

function reservedText(until: When): string {
  return `Your trailer is reserved until ${yardClock(until)}. Pay the rest of your first payment by then, or the rental is cancelled and the reserve fee is not refunded.`;
}

export function rentalStage(rental: ProgressRental): Stage {
  if (rental.cancelRequestedAt && beforePickup(rental as Rental)) {
    const step = rental.status === "pending_agreement" ? 3 : rental.status === "pending_payment" ? 4 : 5;
    return { step, text: "You asked us to cancel this rental. We will cancel it and confirm by email.", action: null };
  }
  if (needsNewSignature(rental as Rental)) {
    return { step: null, text: "The terms of your rental changed. Your rental carries on while you sign the updated agreement.", action: { label: "Sign the updated agreement", to: `/agreement/${rental.id}` } };
  }
  switch (rental.status) {
    case "pending_agreement":
      return { step: 3, text: "Your rental agreement is ready. Read it, sign it and choose a pickup time.", action: { label: "Sign your agreement", to: `/agreement/${rental.id}` } };
    case "pending_payment":
      if (rental.reservedUntil) return { step: 4, text: reservedText(rental.reservedUntil), action: { label: "Pay the rest", to: `/dashboard/payment/${rental.id}` } };
      return { step: 4, text: "Your agreement is signed. Your first payment activates the rental and is due before pickup.", action: { label: "Make your first payment", to: `/dashboard/payment/${rental.id}` } };
    case "active":
      if (awaitingPickup(rental as Rental)) {
        return { step: 5, text: `Your first payment is in and your trailer is waiting for pickup. Your ${FIRST_PERIOD_DAYS} days start the day you pick it up. Confirm your pickup time with us. Our yard: ${YARD.fullAddress}, ${YARD.landmark}. Yard hours: ${COMPANY.hours}.`, action: pickupAction() };
      }
      return { step: 5, text: `Your rental is active. Confirm your pickup time with us. Our yard: ${YARD.fullAddress}, ${YARD.landmark}. Yard hours: ${COMPANY.hours}.`, action: pickupAction() };
    case "active_in_use":
      return { step: null, text: "Your rental is active and you have the trailer.", action: null };
    case "completed":
      return { step: null, text: "This rental is completed.", action: null };
    default:
      return {
        step: null, action: null,
        text: rental.reserveLapsedAt && rental.reservedUntil
          ? `Your reservation ended on ${yardClock(rental.reservedUntil)} before the rest of the first payment was made, so this rental was cancelled and the trailer was released. The reserve fee is not refunded.`
          : "This rental was cancelled.",
      };
  }
}

function documentsAction(state: RenterState): NextAction | null {
  const missing = missingDocs(state.docTypes, state);
  if (missing.length) return { label: `Upload your ${docList(missing)}`, to: `#${DOCUMENTS_ANCHOR}` };
  return state.docsStatus === "not_submitted" ? { label: "Submit your documents for review", to: "submit-documents" } : null;
}

/** An application with no rental yet. */
export function applicationStage(app: ProgressApplication, state: RenterState): Stage {
  if (app.status === "rejected") return { step: null, text: "Your last application was not approved.", action: { label: "Browse trailers", to: "/#trailers" } };
  if (app.status === "needs_info" && app.replyPath) {
    return { step: 1, text: "We have a question about your application.", action: { label: "Answer our questions", to: app.replyPath } };
  }
  if (app.status !== "approved") return { step: 1, text: "We are reviewing your application. We typically answer by email within 24 hours.", action: null };

  const documents = documentsAction(state);
  if (documents) {
    const missing = missingDocs(state.docTypes, state);
    return { step: 2, text: `Your application is approved. ${missing.length ? `We need your ${docList(missing)} next.` : "Submit your documents and we will review them."}`, action: documents };
  }
  return state.docsStatus === "reviewed"
    ? { step: 3, text: "Your documents are approved. We are preparing your agreement and will email you when it is ready to sign.", action: null }
    : { step: 2, text: "We are reviewing your documents. We will email you when your agreement is ready to sign.", action: null };
}

/**
 * No rental came of this application yet. `rentals` are the company's. An
 * unlinked rental made after it came of it, as far as anyone can tell.
 */
export function hasNoRental(app: Pick<ProgressApplication, "id" | "createdAt">, rentals: Pick<ProgressRental, "applicationId" | "createdAt">[]): boolean {
  return !rentals.some((r) => r.applicationId === app.id || (!r.applicationId && at(r.createdAt) >= at(app.createdAt)));
}

export function renterProgress(state: RenterState): RenterProgress {
  const open = newestFirst(state.rentals.filter(isOpen));
  const waiting = newestFirst(state.applications).find((a) => hasNoRental(a, state.rentals));

  const current = open.find((r) => r.status !== "active_in_use");
  let stage: Stage;
  if (current) {
    stage = rentalStage(current);
    // An active rental waiting for pickup keeps its place while changed terms are signed.
    if (stage.step === null) stage = { ...stage, step: 5 };
  } else if (waiting && (waiting.status !== "rejected" || !open.length)) {
    stage = applicationStage(waiting, state);
  } else if (open.length) {
    stage = rentalStage(open[0]);
  } else {
    stage = { step: 1, text: "Choose a trailer and apply for it online.", action: { label: "Browse trailers", to: "/#trailers" } };
  }

  const outstanding: NextAction[] = [];
  const add = (action: NextAction | null) => {
    if (action && action.to !== stage.action?.to && !outstanding.some((o) => o.to === action.to)) outstanding.push(action);
  };
  // On a closed rental too: the invoice is still owed. The rental's own card has the button.
  for (const r of state.rentals) if (r.paymentOverdueSince) add({ label: "Pay the overdue payment", to: `#${rentalAnchor(r.id)}` });
  for (const r of open) add(rentalStage(r).action);
  for (const r of open) if (isLive(r) && owesFirstPayment(r)) add({ label: "Make your first payment", to: `/dashboard/payment/${r.id}` });
  if (open.length && state.hasCompany) add(documentsAction(state));
  for (const r of open) {
    if (isLive(r) && r.depositPaid && r.startDate && !r.stripeSubscriptionId && !r.subscriptionEndsAt) add({ label: "Set up monthly billing", to: `#${rentalAnchor(r.id)}` });
  }
  for (const a of state.applications) if (a.status === "needs_info" && a.replyPath) add({ label: "Answer our questions about your application", to: a.replyPath });
  return { ...stage, outstanding };
}
