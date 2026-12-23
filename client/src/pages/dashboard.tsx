import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import type { BadgeProps } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import HoldNotice from "@/components/hold-notice";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  AlertCircle, Calendar, CheckCircle, ChevronDown, ChevronUp, Clock, CreditCard, Download, ExternalLink,
  FileCheck, Loader2, Mail, MapPin, MessageSquare, Phone, Receipt, Send, Shield, Trash2, Upload,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Notice, PageTitle, Panel, RateLine, SectionHeading } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import RenewalTerms from "@/components/renewal-terms";
import SignedAgreement from "@/components/signed-agreement";
import UnitHeading from "@/components/unit-heading";
import RenterProgressCard, { NextActionButton } from "@/components/renter-progress-card";
import type { Rental, Document, Company, AdminNote } from "@shared/schema";
import { COMPANY, PHONE_HREF, yardClock } from "@shared/constants";
import { CANCELLATION_NOTICE_DAYS, CANCELLATION_POLICY, FIRST_PERIOD_DAYS, RENEWAL_TERMS_VERSION, checkoutTrial, noticeEndsAt } from "@shared/renewal";
import { LATE_FEE_RULE, SERVICE_PLAN, firstPaymentDueCents, formatCents, monthlyTotalCents, servicePlanCents } from "@shared/pricing";
import { AWAITING_PICKUP_LABEL, awaitingPickup, beforePickup, canBeSigned, hasPendingPrice, isLive, needsNewSignature, owesFirstPayment, reserveState, termsToSign, trailerIsOut } from "@shared/rental-rules";
import { DOC_ACCEPT, DOC_LABELS, DOC_MAX_BYTES, docLabel, docList, missingDocs, renterMayDelete, requiredDocs } from "@shared/documents";
import { DOCUMENTS_ANCHOR, applicationStage, rentalAnchor, rentalOf, rentalStage, renterProgress, type RenterProgress, type RenterState } from "@shared/renter-progress";
import { apiRequest, serverMessage } from "@/lib/queryClient";

interface ApplicationTrailer {
  id: string; name: string; vin: string; priceMonthly: number | null; location: string | null; primaryPhoto: string | null;
}

interface ApplicationNote {
  id: string; body: string; authorId: string; createdAt: string;
}

interface ApplicationAuditEntry {
  id: string; actionType: string; description: string; createdAt: string;
}

interface DashboardApplication {
  id: string; trailerId: string; companyName: string; ownerName: string;
  email: string; dotNumber: string; mcNumber: string | null; phone: string;
  intendedUse: string; status: string; adminNotes: string | null;
  servicePlan: boolean; replyPath: string | null; archivedAt: string | null;
  createdAt: string;
  trailer: ApplicationTrailer | null;
  notes: ApplicationNote[];
  auditHistory: ApplicationAuditEntry[];
}

// Rental row as /api/dashboard serializes it: timestamps arrive as ISO strings.
type DashboardRental = Omit<Rental, "subscriptionEndsAt" | "subscriptionCancelRequestedAt"> & {
  subscriptionEndsAt?: string | null;
  subscriptionCancelRequestedAt?: string | null;
  trailerName: string;
  hasEngineHours: boolean;
  earlierAgreements: { id: string; fileName: string; url: string }[];
};

interface DashboardData {
  user: { id: string; email: string; firstName: string; lastName: string; role: string; companyId: string | null | undefined };
  emailVerified: boolean;
  rentals: DashboardRental[];
  documents: Document[];
  company: Company | null;
  applications: DashboardApplication[];
}

const DOC_TYPES = [
  { key: "coi", icon: Shield },
  { key: "certificate_of_authority", icon: FileCheck },
  { key: "drivers_license", icon: CreditCard },
];

type StatusTag = { label: string; variant: BadgeProps["variant"] };

const RENTAL_STATUS_LABELS: Record<string, StatusTag> = {
  pending_agreement: { label: "Pending Agreement", variant: "warning" },
  pending_payment: { label: "Pending Payment", variant: "warning" },
  active: { label: "Active", variant: "success" },
  active_in_use: { label: "In Use", variant: "info" },
  completed: { label: "Completed", variant: "secondary" },
  cancelled: { label: "Cancelled", variant: "destructive" },
};

const APP_STATUS: Record<string, StatusTag & { icon: ReactNode }> = {
  pending:    { label: "Under Review", variant: "warning",     icon: <Clock className="h-3.5 w-3.5" /> },
  needs_info: { label: "Info Needed",  variant: "info",        icon: <AlertCircle className="h-3.5 w-3.5" /> },
  approved:   { label: "Approved",     variant: "success",     icon: <CheckCircle className="h-3.5 w-3.5" /> },
  rejected:   { label: "Not Approved", variant: "destructive", icon: <AlertCircle className="h-3.5 w-3.5" /> },
};

const INVOICE_STATUS: Record<string, BadgeProps["variant"]> = { paid: "success", open: "warning", void: "destructive" };

// Actions that sit inside a sentence.
const textButton = "inline-flex min-h-11 items-center font-bold text-primary underline underline-offset-[3px] hover:decoration-2";

/** A ruled section of a card that opens on demand. */
function Fold({ icon: Icon, label, extra, open, onToggle, children }: {
  icon: LucideIcon; label: string; extra?: ReactNode; open: boolean; onToggle: () => void; children: ReactNode;
}) {
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <div className="mt-3 border-t border-border pt-1">
      <button
        type="button"
        aria-expanded={open}
        className="flex min-h-11 w-full items-center gap-2 text-left font-bold text-heading underline-offset-4 hover:underline"
        onClick={onToggle}
      >
        <Icon className="h-4 w-4 shrink-0" />
        <span>{label}</span>
        {extra}
        <Chevron className="ml-auto h-5 w-5 shrink-0" />
      </button>
      {open && <div className="pb-1 pt-2">{children}</div>}
    </div>
  );
}

/** One message between the renter and the yard. */
function Letter({ mine, date, body }: { mine: boolean; date: string; body: string }) {
  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[85%] border px-3 py-2 text-[0.9375rem] ${mine ? "border-maroon bg-secondary" : "border-input bg-background"}`}>
        <p className="mb-1 text-sm text-muted-foreground">
          {mine ? "You" : "Deluxe Logistics"} · {new Date(date).toLocaleDateString()}
        </p>
        <p className="whitespace-pre-wrap leading-snug [overflow-wrap:anywhere]">{body}</p>
      </div>
    </div>
  );
}

function RentalMessageThread({ rentalId, currentUserId }: { rentalId: string; currentUserId: string }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [newMsg, setNewMsg] = useState("");
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const { data: messages, isLoading } = useQuery<AdminNote[]>({
    queryKey: ["/api/rentals", rentalId, "messages"],
    queryFn: async () => {
      const res = await fetch(`/api/rentals/${rentalId}/messages`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load messages");
      return res.json() as Promise<AdminNote[]>;
    },
    enabled: expanded,
    refetchInterval: expanded ? 30000 : false,
  });

  const sendMut = useMutation({
    mutationFn: async (body: string) => {
      const res = await apiRequest("POST", `/api/rentals/${rentalId}/messages`, { body });
      if (!res.ok) throw new Error("Failed to send message");
      return res.json();
    },
    onSuccess: () => {
      setNewMsg("");
      qc.invalidateQueries({ queryKey: ["/api/rentals", rentalId, "messages"] });
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 100);
    },
    onError: () => toast({ title: "Failed to send message", variant: "destructive" }),
  });

  const unreadCount = messages?.filter(m => m.authorId !== currentUserId && !m.isPinned).length ?? 0;

  return (
    <Fold
      icon={MessageSquare}
      label={`Messages${messages && messages.length > 0 ? ` (${messages.length})` : ""}`}
      extra={!expanded && unreadCount > 0 && <Badge variant="info" className="ml-1">{unreadCount} new</Badge>}
      open={expanded}
      onToggle={() => setExpanded(v => !v)}
    >
      <div className="space-y-3">
        {isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : !messages || messages.length === 0 ? (
          <p className="text-[0.9375rem]">No messages yet. Use this thread to communicate with Deluxe Logistics.</p>
        ) : (
          <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {[...messages].reverse().map(msg => (
              <Letter key={msg.id} mine={msg.authorId === currentUserId} date={String(msg.createdAt)} body={msg.body} />
            ))}
            <div ref={bottomRef} />
          </div>
        )}
        <div className="flex gap-2">
          <Textarea
            className="h-16 min-h-0 resize-none"
            placeholder="Type a message to Deluxe Logistics…"
            value={newMsg}
            onChange={e => setNewMsg(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.shiftKey && newMsg.trim()) {
                e.preventDefault();
                sendMut.mutate(newMsg.trim());
              }
            }}
          />
          <Button
            variant="outline"
            size="icon"
            className="shrink-0 self-end"
            aria-label="Send message"
            disabled={!newMsg.trim() || sendMut.isPending}
            onClick={() => newMsg.trim() && sendMut.mutate(newMsg.trim())}
          >
            {sendMut.isPending ? <Loader2 className="animate-spin" /> : <Send />}
          </Button>
        </div>
      </div>
    </Fold>
  );
}

interface InvoiceEntry {
  id: string; amount: number; description: string | null;
  createdAt: string; receiptUrl?: string | null; invoiceUrl?: string | null; pdfUrl?: string | null;
  amountRefunded?: number;
}

interface InvoiceData {
  charges: (InvoiceEntry & { status: string | null })[];
  invoices: (InvoiceEntry & { status: string | null })[];
}

function RentalInvoiceHistory({ rentalId }: { rentalId: string }) {
  const [expanded, setExpanded] = useState(false);
  const { data, isLoading } = useQuery<InvoiceData>({
    queryKey: ["/api/rentals", rentalId, "invoices"],
    queryFn: async () => {
      const res = await fetch(`/api/rentals/${rentalId}/invoices`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json() as Promise<InvoiceData>;
    },
    enabled: expanded,
  });

  const totalEntries = (data?.charges.length ?? 0) + (data?.invoices.length ?? 0);

  return (
    <Fold
      icon={Receipt}
      label={`Payment History${totalEntries > 0 ? ` (${totalEntries})` : ""}`}
      open={expanded}
      onToggle={() => setExpanded(v => !v)}
    >
      {isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : !data || totalEntries === 0 ? (
        <p className="text-[0.9375rem]">No payment records found yet.</p>
      ) : (
        <ul className="border-t border-maroon">
          {[...data.charges, ...data.invoices].sort((a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          ).map(entry => (
            <li key={entry.id} className="flex items-center justify-between gap-3 border-b border-border py-2 text-[0.9375rem]">
              <div className="min-w-0">
                <p className="font-bold">{entry.description ?? "Payment"}</p>
                <p className="text-sm text-muted-foreground">{new Date(entry.createdAt).toLocaleDateString()}</p>
                {!!entry.amountRefunded && (
                  <Badge variant="secondary" className="mt-1">{entry.amountRefunded >= entry.amount ? "Refunded" : `${formatCents(entry.amountRefunded)} refunded`}</Badge>
                )}
                {entry.status && entry.status !== "succeeded" && (
                  <Badge variant={INVOICE_STATUS[entry.status] ?? "secondary"} className="mt-1">{entry.status}</Badge>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <span className={`font-bold ${entry.status === "open" ? "text-warning" : "text-foreground"}`}>
                  ${(entry.amount / 100).toLocaleString()}
                </span>
                {(entry.receiptUrl ?? entry.invoiceUrl ?? entry.pdfUrl) && (
                  <a
                    href={(entry.receiptUrl ?? entry.invoiceUrl ?? entry.pdfUrl)!}
                    target="_blank"
                    rel="noreferrer"
                    className="grid h-11 w-11 place-items-center text-primary hover:bg-accent"
                    title="View receipt"
                    aria-label="View receipt"
                  >
                    <Download className="h-5 w-5" />
                  </a>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Fold>
  );
}

function planNote(cents: number): string {
  return cents > 0 ? ` + ${formatCents(cents)} ${SERVICE_PLAN.name}` : "";
}

function ApplicationCard({ app, state, rental, current, currentUserId, onSubmitDocuments, submitting }: {
  app: DashboardApplication;
  state: RenterState;
  /** The rental that came of this application, if there is one. */
  rental: DashboardRental | undefined;
  /** What the card at the top of the page already says; it is not said twice. */
  current: RenterProgress;
  currentUserId: string;
  onSubmitDocuments: () => void;
  submitting: boolean;
}) {
  const next = rental ? rentalStage(rental) : applicationStage(app, state);
  const saidAbove = next.text === current.text;
  const [notesOpen, setNotesOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const status = APP_STATUS[app.status] ?? { label: app.status, variant: "secondary" as const, icon: null };
  const t = app.trailer;

  return (
    <Panel
      as="h3"
      title={`Application #${app.id.slice(-8).toUpperCase()}`}
      action={<Badge variant={status.variant}>{status.icon}{status.label}</Badge>}
    >
      <p className="mb-3 text-[0.9375rem] text-muted-foreground">
        Submitted {new Date(app.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
      </p>

      {/* Trailer info */}
      {t ? (
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:gap-4">
          {t.primaryPhoto && (
            <img src={t.primaryPhoto} alt="Trailer" className="h-40 w-full shrink-0 border-4 border-maroon object-cover sm:h-28 sm:w-40" />
          )}
          <UnitHeading as="p" label={t.name}>
            <p className="mt-1 [overflow-wrap:anywhere]">VIN: {t.vin}</p>
            {t.location && (
              <p className="flex items-center gap-1"><MapPin className="h-4 w-4 shrink-0 text-primary" />{t.location}</p>
            )}
            {rental ? (
              <>
                <p className="font-bold text-heading">Your rate: {formatCents(rental.monthlyRate)}{planNote(servicePlanCents(rental))}/month</p>
                {rental.trailerId !== app.trailerId && <p>Your rental is for the {rental.trailerName}.</p>}
              </>
            ) : t.priceMonthly != null && (
              <p className="font-bold text-heading">
                List price: {formatCents(t.priceMonthly)}{app.servicePlan ? planNote(SERVICE_PLAN.monthlyCents) : ""}/month
              </p>
            )}
          </UnitHeading>
        </div>
      ) : null}

      {/* Admin message if rejected/needs_info */}
      {app.status === "rejected" && app.adminNotes && (
        <Notice tone="danger" title="Reason:">{app.adminNotes}</Notice>
      )}
      {app.status === "needs_info" && (
        <Notice tone="info">
          {next.text} {app.replyPath ? "The correspondence below has the details." : "We have your answer."}
          {next.action && !saidAbove && <div className="mt-2"><NextActionButton small action={next.action} onSubmitDocuments={onSubmitDocuments} submitting={submitting} /></div>}
        </Notice>
      )}
      {app.status === "approved" && !saidAbove && (
        <Notice tone="success">
          {next.text}
          {next.action && <div className="mt-2"><NextActionButton small action={next.action} onSubmitDocuments={onSubmitDocuments} submitting={submitting} /></div>}
        </Notice>
      )}

      {/* Correspondence */}
      {app.notes.length > 0 && (
        <Fold icon={MessageSquare} label={`Correspondence (${app.notes.length})`} open={notesOpen} onToggle={() => setNotesOpen(v => !v)}>
          <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
            {[...app.notes].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()).map(note => (
              <Letter key={note.id} mine={note.authorId === currentUserId} date={note.createdAt} body={note.body} />
            ))}
          </div>
        </Fold>
      )}

      {/* Activity history */}
      {app.auditHistory.length > 0 && (
        <Fold icon={Clock} label={`Activity (${app.auditHistory.length})`} open={historyOpen} onToggle={() => setHistoryOpen(v => !v)}>
          <ul className="max-h-72 overflow-y-auto border-t border-maroon pr-1 text-[0.9375rem]">
            {[...app.auditHistory].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).map(entry => (
              <li key={entry.id} className="flex items-start gap-3 border-b border-border py-2">
                <span className="w-14 shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">
                  {new Date(entry.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                </span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{entry.description}</span>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </Panel>
  );
}

// Same zone as the emails (COMPANY.timeZone), so the renter sees one date everywhere.
function formatEndDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: COMPANY.timeZone });
}

// Renewal terms + consent checkbox directly above the Stripe Checkout button.
// The consent and the terms version travel with the request so the server can
// record what the renter agreed to before the subscription is created.
function MonthlyBillingSetup({ rental }: { rental: DashboardRental }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [agreed, setAgreed] = useState(false);
  const [starting, setStarting] = useState(false);

  async function start() {
    if (!agreed) return;
    setStarting(true);
    try {
      const res = await apiRequest("POST", "/api/stripe/create-subscription-session", {
        rentalId: rental.id,
        renewalConsent: true,
        renewalTermsVersion: RENEWAL_TERMS_VERSION,
      });
      const data = await res.json() as { url?: string; alreadyActive?: boolean };
      if (data.alreadyActive || !data.url) {
        // Stripe already had a live subscription for this rental (its webhook
        // had not landed yet); the server attached it, so just refresh.
        toast({ title: "Monthly billing is already active", description: "Your earlier setup went through. No second subscription was created." });
        qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
        setStarting(false);
        return;
      }
      window.location.href = data.url;
    } catch (err) {
      toast({ title: "Error", description: serverMessage(err, "Could not start subscription setup."), variant: "destructive" });
      setStarting(false);
    }
  }

  const checkboxId = `renewal-consent-${rental.id}`;
  // The same rule the server gives Stripe Checkout.
  const trial = checkoutTrial(rental.startDate);
  const total = formatCents(monthlyTotalCents(rental));
  return (
    <div className="mt-4 space-y-3 border border-input bg-background p-4">
      <h4 className="lettering text-2xl font-normal">Monthly billing</h4>
      {/* Terms at normal size and colour so the consent is conspicuous, not fine print */}
      <RenewalTerms monthlyRate={rental.monthlyRate} servicePlanMonthly={servicePlanCents(rental)}>
        {trial.kind === "none"
          ? `The days covered by your first payment have passed, so the first monthly charge of ${total} is made when you set up billing.`
          : `Nothing is charged today. Your first monthly charge of ${total} is on ${formatEndDate(trial.firstChargeAt.toISOString())}.`}
      </RenewalTerms>
      <div className="flex items-start gap-3">
        <Checkbox id={checkboxId} checked={agreed} onCheckedChange={v => setAgreed(v === true)} className="mt-3" />
        <label htmlFor={checkboxId} className="flex min-h-11 cursor-pointer items-center font-bold leading-snug">
          I agree to these automatic renewal terms
        </label>
      </div>
      <Button className="w-full sm:w-auto" disabled={!agreed || starting} onClick={start}>
        {starting ? <Loader2 className="animate-spin" /> : <CreditCard />} Set Up Monthly Billing
      </Button>
    </div>
  );
}

// Shown once a subscription exists: the renewal cadence plus a confirm-first cancel.
// A cancellation is immediate and binding; rent stops after the later of the end
// of the current billing month and 30 days from the request (the signed agreement
// is month-to-month with 30 days' written notice), so the server decides the date.
function MonthlyBillingStatus({ rental }: { rental: DashboardRental }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [endsAt, setEndsAt] = useState<string | null>(rental.subscriptionEndsAt ?? null);
  // The optimistic value set on cancel gives way to whatever the next refetch
  // says (a schedule reversed in the Stripe dashboard clears it).
  useEffect(() => { setEndsAt(rental.subscriptionEndsAt ?? null); }, [rental.subscriptionEndsAt]);
  const cancelRequested = !!rental.subscriptionCancelRequestedAt || !!endsAt;
  // Only show an end date for a subscription that still exists; a stale date on a
  // rental whose subscription was cleared would be misleading.
  const showsEndDate = !!rental.stripeSubscriptionId && !!endsAt;

  const cancelMut = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/rentals/${rental.id}/cancel-subscription`);
      return res.json() as Promise<{ endsAt: string }>;
    },
    onSuccess: (data) => {
      setEndsAt(data.endsAt);
      qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
      toast({
        title: "Monthly billing cancelled",
        description: `Monthly rent stops after ${formatEndDate(data.endsAt)}. Return the trailer by that date under your rental agreement.`,
      });
    },
    onError: (err) => toast({ title: "Could not cancel billing", description: serverMessage(err, "Please try again or contact us."), variant: "destructive" }),
  });

  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-2 text-[0.9375rem]">
      <Calendar className="h-4 w-4 shrink-0 text-primary" />
      {showsEndDate ? (
        <span>Monthly billing ends {formatEndDate(endsAt!)}</span>
      ) : cancelRequested ? (
        <span>Monthly billing cancellation requested</span>
      ) : (
        <>
          <span>Monthly billing: renews on the same day each month</span>
          <span aria-hidden>·</span>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <button className={textButton} disabled={cancelMut.isPending}>
                {cancelMut.isPending ? "Cancelling…" : "Cancel monthly billing"}
              </button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Cancel monthly billing?</AlertDialogTitle>
                <AlertDialogDescription>
                  This request is immediate and binding. {CANCELLATION_POLICY}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep billing</AlertDialogCancel>
                <AlertDialogAction onClick={() => cancelMut.mutate()}>Cancel monthly billing</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}
    </div>
  );
}

// After the subscription has actually ended (Stripe's customer.subscription.deleted),
// say so instead of silently offering to set billing up again; a renter who
// changed their mind can still restart, which collects a fresh consent.
function MonthlyBillingEnded({ rental }: { rental: DashboardRental }) {
  const [restart, setRestart] = useState(false);
  if (restart) return <MonthlyBillingSetup rental={rental} />;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-2 text-[0.9375rem]">
      <Calendar className="h-4 w-4 shrink-0 text-primary" />
      <span className="min-w-0 flex-1 basis-56">Monthly billing ended {formatEndDate(rental.subscriptionEndsAt!)}. Return the trailer by that date under your rental agreement.</span>
      <span aria-hidden>·</span>
      <button className={textButton} onClick={() => setRestart(true)}>Set up monthly billing again</button>
    </div>
  );
}

// Before the pickup there is no date to bill from: the first payment covers the 30 days that start with it.
function MonthlyBillingAtPickup({ rental }: { rental: DashboardRental }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-2 text-[0.9375rem]">
      <Calendar className="h-4 w-4 shrink-0 text-primary" />
      <span className="min-w-0 flex-1 basis-56">
        Your first payment covers the first {FIRST_PERIOD_DAYS} days from pickup.{" "}
        {rental.renewalConsentAt
          ? `Monthly billing of ${formatCents(monthlyTotalCents(rental))} starts ${FIRST_PERIOD_DAYS} days after pickup.`
          : "You can set up monthly billing here once you have picked up the trailer."}
      </span>
    </div>
  );
}

// The page to pay on is Stripe's, asked for on each click because its address
// expires. A new card given there also pays the following months.
function PaymentOverdue({ rental }: { rental: DashboardRental }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [opening, setOpening] = useState(false);
  async function open() {
    setOpening(true);
    try {
      const data = await (await apiRequest("GET", `/api/rentals/${rental.id}/overdue-invoice`)).json() as { url?: string };
      if (data.url) {
        window.location.href = data.url;
        return;
      }
      toast({ title: "Nothing is overdue", description: "This payment has already been settled." });
      qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
    } catch (err) {
      toast({ title: "Payment page not opened", description: serverMessage(err, "Please try again or contact us."), variant: "destructive" });
    }
    setOpening(false);
  }
  return (
    <Notice tone="danger" className="mb-4" title={`Payment overdue${rental.overdueAmount != null ? `: ${formatCents(rental.overdueAmount)}` : ""}`}>
      <p>A payment for this rental did not go through. Pay it now with your card or a new one. {LATE_FEE_RULE}</p>
      <Button className="mt-3" disabled={opening} onClick={open}>
        {opening ? <Loader2 className="animate-spin" /> : <CreditCard />} Update Card and Pay
      </Button>
    </Notice>
  );
}

// Notice for a rental with no monthly billing to cancel. It ends nothing by
// itself: the rental stays open until the yard closes it.
function EndRental({ rental }: { rental: DashboardRental }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const notice = useMutation({
    mutationFn: () => apiRequest("POST", `/api/rentals/${rental.id}/cancel-subscription`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
      toast({ title: "Notice received", description: "We emailed you a copy." });
    },
    onError: (err) => toast({ title: "Notice not sent", description: serverMessage(err, "Please try again or contact us."), variant: "destructive" }),
  });

  if (rental.noticeGivenAt) {
    return (
      <Notice tone="info" className="mt-3">
        {`We received your notice to end this rental. The ${CANCELLATION_NOTICE_DAYS} days end on ${formatEndDate(noticeEndsAt(rental.noticeGivenAt).toISOString())}; return the trailer by then. Your rental stays open until the yard confirms the return.`}
      </Notice>
    );
  }
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <button className={textButton} disabled={notice.isPending}>{notice.isPending ? "Sending…" : "Give notice to end this rental"}</button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>End this rental?</AlertDialogTitle>
          <AlertDialogDescription>
            {`Your agreement asks for ${CANCELLATION_NOTICE_DAYS} days' notice, which starts now. Return the trailer by the end of it. Rent for those days is still owed, and your rental stays open until the yard confirms the trailer is back.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep my rental</AlertDialogCancel>
          <AlertDialogAction onClick={() => notice.mutate()}>Give notice</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// Before the pickup the renter asks and an admin cancels, which also sends the
// money back. The rental stays as it is until then.
function CancelBeforePickup({ rental }: { rental: DashboardRental }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const fee = rental.reserveFeeAmount ? formatCents(rental.reserveFeeAmount) : null;
  const ask = useMutation({
    mutationFn: () => apiRequest("POST", `/api/rentals/${rental.id}/cancel-request`, { note: note.trim() || undefined }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
      toast({ title: "Request sent", description: "We will cancel the rental and confirm by email." });
    },
    onError: (err) => toast({ title: "Request not sent", description: serverMessage(err, "Please try again or contact us."), variant: "destructive" }),
  });
  const refund = rental.depositPaid
    ? `Everything you paid is refunded${fee ? ` except the ${fee} reserve fee` : ""}.`
    : fee ? `The ${fee} reserve fee is not refunded.` : "You have not paid anything yet, so there is nothing to refund.";

  if (rental.cancelRequestedAt) {
    return <Notice tone="info" className="mt-3" title="Cancellation requested">You asked us on {yardClock(rental.cancelRequestedAt)} to cancel this rental. We will cancel it and confirm by email. {refund}</Notice>;
  }
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <button className={textButton} disabled={ask.isPending}>{ask.isPending ? "Sending…" : "Ask to cancel before pickup"}</button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Ask us to cancel this rental?</AlertDialogTitle>
          <AlertDialogDescription>You have not picked up the trailer. We will cancel the rental and confirm by email. {refund}</AlertDialogDescription>
        </AlertDialogHeader>
        <div>
          <Label htmlFor={`cancel-note-${rental.id}`}>Anything we should know? (optional)</Label>
          <Textarea id={`cancel-note-${rental.id}`} rows={2} maxLength={500} className="mt-1.5" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep my rental</AlertDialogCancel>
          <AlertDialogAction onClick={() => ask.mutate()}>Send request</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function Dashboard() {
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const qc = useQueryClient();
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [uploadingType, setUploadingType] = useState<string | null>(null);

  // Check for payment return from Stripe
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("payment") === "success") {
      // The renter's bank sent them back here. Stripe adds the outcome to the
      // address; the server checks the payment itself before activating.
      const intentId = params.get("payment_intent");
      const rentalId = params.get("rentalId");
      const redirectStatus = params.get("redirect_status");
      window.history.replaceState({}, "", "/dashboard");
      if (redirectStatus !== "failed" && (!intentId || !rentalId)) {
        toast({ title: "Confirming your payment", description: "Your rental below updates once Stripe confirms it. Please do not pay again." });
        qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
      } else if (redirectStatus === "failed" || !intentId || !rentalId) {
        toast({ title: "Payment not completed", description: "Your card was not charged. You can try again from your rental below.", variant: "destructive" });
      } else {
        (async () => {
          try {
            const res = await apiRequest("POST", "/api/stripe/payment-succeeded", { rentalId, paymentIntentId: intentId });
            const { success, reserved } = (await res.json()) as { success: boolean; reserved?: boolean };
            toast(success && reserved
              ? { title: "Trailer reserved", description: "We received your reserve fee. Your rental below shows how long it is held." }
              : success
              ? { title: "Payment received", description: "We received your first payment. The next step is to pick up your trailer." }
              : { title: "Payment received, rental not active", description: "This rental can no longer take a payment. Our team has been alerted and will contact you about a refund.", variant: "destructive" });
          } catch (err) {
            toast({ title: "Payment not confirmed yet", description: serverMessage(err, "Please check back shortly. Do not pay again until this page updates.") });
          }
          qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
        })();
      }
    } else if (params.get("payment") === "cancelled") {
      toast({ title: "Payment cancelled", description: "Your payment was not completed.", variant: "destructive" });
      window.history.replaceState({}, "", "/dashboard");
    } else if (params.get("subscription") === "success") {
      const sessionId = params.get("session_id");
      window.history.replaceState({}, "", "/dashboard");
      // Attach the subscription now rather than waiting for Stripe's webhook,
      // so the setup box does not reappear for the next few seconds.
      (async () => {
        let outcome: string | null = null;
        if (sessionId) {
          try {
            const res = await apiRequest("POST", "/api/stripe/subscription-session-complete", { sessionId });
            outcome = ((await res.json()) as { outcome?: string }).outcome ?? null;
          } catch {
            // The webhook attaches it; the dashboard refreshes below either way.
          }
        }
        qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
        if (outcome === "duplicate_kept_existing") {
          toast({
            title: "Monthly billing was already active",
            description: "This rental already had monthly billing, so we kept the existing one and alerted our team to cancel and refund the duplicate.",
            variant: "destructive",
          });
        } else if (outcome === "rental_closed") {
          toast({
            title: "This rental is closed",
            description: "Monthly billing was not added to it. Our team has been alerted and will cancel it and refund any charge.",
            variant: "destructive",
          });
        } else {
          toast({ title: "Monthly billing set up", description: "Your monthly rental billing is now active." });
        }
      })();
    }
  }, []);

  // Navigate to the Stripe Elements payment page
  function startDepositPayment(rentalId: string) {
    navigate(`/dashboard/payment/${rentalId}`);
  }

  useEffect(() => {
    if (authLoading) return;
    if (!user) navigate(loginPath());
    else if (user.role === "admin") navigate("/admin");
  }, [user, authLoading, navigate]);

  const { data: dashData, isLoading: dataLoading } = useQuery<DashboardData>({
    queryKey: ["/api/dashboard"],
    enabled: !!user && user.role === "renter",
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/documents/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
      toast({ title: "Document removed" });
    },
    onError: (e: unknown) => {
      qc.invalidateQueries({ queryKey: ["/api/dashboard"] }); // it may have been reviewed since
      toast({ title: "Document not removed", description: serverMessage(e, "Please try again."), variant: "destructive" });
    },
  });

  const submitDocsMut = useMutation({
    mutationFn: () => apiRequest("POST", "/api/documents/submit"),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
      toast({ title: "Documents submitted", description: "We will review them and email you your rental agreement to sign." });
    },
    onError: (e: unknown) => toast({ title: "Could not submit", description: serverMessage(e, "Please try again."), variant: "destructive" }),
  });

  const resendVerificationMut = useMutation({
    mutationFn: () => apiRequest("POST", "/api/auth/resend-verification"),
    onSuccess: () => toast({ title: "Email sent", description: `Open the link we sent to ${user?.email}.` }),
    onError: (e: unknown) => toast({ title: "Email not sent", description: serverMessage(e, "Please try again."), variant: "destructive" }),
  });

  async function handleUpload(type: string, file: File) {
    if (file.size > DOC_MAX_BYTES) {
      toast({ title: "File too large", description: "The maximum is 20MB.", variant: "destructive" });
      return;
    }
    setUploadingType(type);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("type", type);
      const res = await fetch("/api/documents/upload", {
        method: "POST",
        body: form,
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json() as { message: string };
        throw new Error(err.message);
      }
      await qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
      toast({ title: "Document uploaded successfully" });
    } catch (e: unknown) {
      toast({ title: "Upload failed", description: e instanceof Error ? e.message : "Unknown error", variant: "destructive" });
    } finally {
      setUploadingType(null);
    }
  }

  if (authLoading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  const rentals: DashboardRental[] = dashData?.rentals ?? [];
  const docs: Document[] = dashData?.documents ?? [];
  const company: Company | null = dashData?.company ?? null;
  const applications: DashboardApplication[] = dashData?.applications ?? [];

  const docsByType = docs.reduce<Record<string, Document[]>>((acc, d) => {
    if (!acc[d.type]) acc[d.type] = [];
    acc[d.type].push(d);
    return acc;
  }, {});

  const carrier = { mcNumber: company?.mcNumber ?? null };
  const missing = missingDocs(docs.map(d => d.type), carrier);
  const renterState: RenterState = {
    hasCompany: !!company,
    docsStatus: company?.docsStatus ?? "not_submitted",
    docTypes: docs.map(d => d.type),
    ...carrier,
    applications: applications.filter(a => !a.archivedAt),
    rentals,
  };
  const progress = renterProgress(renterState);
  // Once a rental has its agreement, the documents no longer lead to one.
  const agreementComing = !rentals.some(r => r.status !== "cancelled" && r.status !== "completed");
  const documentActions = { onSubmitDocuments: () => submitDocsMut.mutate(), submitting: submitDocsMut.isPending };

  return (
    <PageShell>
      {/* Page header */}
      <PageTitle
        title={<>Welcome back, {user.firstName}</>}
        lead={user.email}
      />

      {/* Nothing is shown until the email is confirmed: see /api/dashboard */}
      {dashData && !dashData.emailVerified && (
        <Notice tone="info" title="Confirm your email" className="mb-8">
          <p className="mb-3">
            We sent a link to {user.email}. Open it to see your applications and rentals here.
          </p>
          <Button disabled={resendVerificationMut.isPending} onClick={() => resendVerificationMut.mutate()}>
            {resendVerificationMut.isPending ? "Sending…" : "Send the link again"}
          </Button>
        </Notice>
      )}

      {dashData?.emailVerified && <RenterProgressCard progress={progress} {...documentActions} />}

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
        {/* Left column */}
        <div className="min-w-0 space-y-8 lg:col-span-2">

          {/* Company info */}
          {dataLoading ? (
            <Skeleton className="h-32 w-full" />
          ) : company ? (
            <Panel title="Company Profile">
              <dl className="grid gap-x-8 sm:grid-cols-2 [&_dd]:min-w-0 [&_dd]:[overflow-wrap:anywhere]">
                <RateLine label="Company">{company.name}</RateLine>
                <RateLine label="Owner">{company.ownerName}</RateLine>
                {company.dotNumber && <RateLine label="DOT">{company.dotNumber}</RateLine>}
                {company.mcNumber && <RateLine label="MC">{company.mcNumber}</RateLine>}
                {company.phone && <RateLine label="Phone">{company.phone}</RateLine>}
                {company.email && <RateLine label="Email">{company.email}</RateLine>}
              </dl>
            </Panel>
          ) : null}

          {/* Applications */}
          {(dataLoading || applications.length > 0) && (
            <div>
              <SectionHeading title="Your Applications" className="mb-4" />
              {dataLoading ? (
                <Skeleton className="h-32 w-full" />
              ) : (
                <div className="space-y-4">
                  {applications.map(app => (
                    <ApplicationCard key={app.id} app={app} state={renterState} current={progress} rental={rentalOf(app.id, rentals)} currentUserId={user.id} {...documentActions} />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Active rentals */}
          <div>
            <SectionHeading title="Your Rentals" className="mb-4" />
            {dataLoading ? (
              <div className="space-y-3">
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : rentals.length === 0 ? (
              <Panel className="text-center">
                <p className="lettering text-2xl text-heading">No active rentals</p>
                <p className="mb-5 mt-2">
                  Browse available trailers and submit an application to get started.
                </p>
                <Button variant="outline" onClick={() => navigate("/")}>
                  Browse Trailers
                </Button>
              </Panel>
            ) : (
              <div className="space-y-4">
                {rentals.map((rental) => {
                  const statusInfo = awaitingPickup(rental) ? { label: AWAITING_PICKUP_LABEL, variant: "info" as const } : RENTAL_STATUS_LABELS[rental.status] ?? { label: rental.status, variant: "secondary" as const };
                  return (
                    <Panel key={rental.id} id={rentalAnchor(rental.id)} className="scroll-mt-24">
                      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                        <UnitHeading label={rental.trailerName}>
                          <p className="mt-1 text-base font-bold">
                            {formatCents(rental.monthlyRate)}{planNote(servicePlanCents(rental))}/month
                          </p>
                          {hasPendingPrice(rental) && (
                            <p className="font-bold text-warning">
                              {formatCents(rental.pendingMonthlyRate ?? rental.monthlyRate)}{planNote(servicePlanCents(termsToSign(rental)))}/month after you sign the updated agreement
                            </p>
                          )}
                          <p className="text-muted-foreground">Rental #{rental.id.slice(-8).toUpperCase()}</p>
                        </UnitHeading>
                        <Badge variant={statusInfo.variant}>{statusInfo.label}</Badge>
                      </div>
                      {rental.paymentOverdueSince && <PaymentOverdue rental={rental} />}
                      {rental.status === "pending_payment" && reserveState(rental) === "held" && (
                        <HoldNotice rental={rental} until={rental.reservedUntil!} className="mb-4" />
                      )}
                      {rental.reserveLapsedAt && <Notice tone="warning" className="mb-4" title="Reservation ended">{rentalStage(rental).text}</Notice>}
                      {rental.returnReportedAt && !rental.returnConfirmedAt && (isLive(rental) || trailerIsOut(rental)) && (
                        <Notice tone="info" className="mb-4">
                          You reported the trailer back on {new Date(rental.returnReportedAt).toLocaleDateString()}. Your rental stays open until the yard confirms it.
                        </Notice>
                      )}
                      {/* What the next-step card at the top of the page asks for is not repeated here. */}
                      <div className="flex flex-wrap gap-2">
                        {canBeSigned(rental) && progress.action?.to !== `/agreement/${rental.id}` && (
                          <Button variant="outline" onClick={() => navigate(`/agreement/${rental.id}`)}>
                            {needsNewSignature(rental) ? "Sign Updated Agreement" : "Sign Agreement"}
                          </Button>
                        )}
                        {owesFirstPayment(rental) && progress.action?.to !== `/dashboard/payment/${rental.id}` && (
                          <Button variant="outline" onClick={() => startDepositPayment(rental.id)}>
                            {rental.reservedUntil ? "Pay the Rest" : "Make First Payment"}
                          </Button>
                        )}
                        {rental.hasEngineHours && (rental.status === "active" || rental.status === "active_in_use") && (
                          <Button variant="outline" onClick={() => navigate(`/dashboard/engine-hours/${rental.id}`)}>
                            <Clock /> Log Engine Hours
                          </Button>
                        )}
                      </div>
                      {/* Monthly billing: consent + setup before a subscription exists, status + cancel while
                          one is live, the end date once it has ended */}
                      {rental.depositPaid && isLive(rental) && !rental.stripeSubscriptionId && (
                        !rental.startDate
                          ? <MonthlyBillingAtPickup rental={rental} />
                          : rental.subscriptionEndsAt
                          ? <MonthlyBillingEnded rental={rental} />
                          : <MonthlyBillingSetup rental={rental} />
                      )}
                      {rental.stripeSubscriptionId && !beforePickup(rental) && rental.status !== "completed" && rental.status !== "cancelled" && (
                        <MonthlyBillingStatus rental={rental} />
                      )}
                      {beforePickup(rental)
                        ? <CancelBeforePickup rental={rental} />
                        : isLive(rental) && !rental.stripeSubscriptionId && !rental.subscriptionCancelRequestedAt && <EndRental rental={rental} />}
                      <SignedAgreement rental={rental} earlier={rental.earlierAgreements} />
                      {/* Message thread for each rental */}
                      <RentalMessageThread rentalId={rental.id} currentUserId={user.id} />
                      {/* Payment history (only if stripe customer exists) */}
                      {rental.stripeCustomerId && (
                        <RentalInvoiceHistory rentalId={rental.id} />
                      )}
                    </Panel>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right column */}
        <div className="min-w-0 space-y-6">

          {/* Document checklist. Uploads need a company, which approval creates. */}
          {(dataLoading || company) && <Panel title="Required Documents" id={DOCUMENTS_ANCHOR} className="scroll-mt-24">
            {dataLoading ? (
              <div className="space-y-3">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : (
              <div className="-mt-4">
                {DOC_TYPES.map(({ key, icon: Icon }) => {
                  const uploaded = docsByType[key] ?? [];
                  const hasDoc = uploaded.length > 0;
                  const isRequired = (requiredDocs(carrier) as string[]).includes(key);
                  return (
                    <div key={key} className="border-b border-border py-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          {hasDoc ? (
                            <CheckCircle className="h-5 w-5 shrink-0 text-success" />
                          ) : (
                            <Icon className="h-5 w-5 shrink-0 text-muted-foreground" />
                          )}
                          <div className="min-w-0 text-[0.9375rem] leading-snug">
                            <span className="font-bold">{DOC_LABELS[key]}</span>
                            {isRequired && !hasDoc && (
                              <span className="ml-1 text-sm font-semibold text-destructive">*required</span>
                            )}
                            {!isRequired && <span className="ml-1 text-sm text-muted-foreground">{key === "certificate_of_authority" ? "(only needed with an MC number)" : "(optional)"}</span>}
                          </div>
                        </div>
                        <input
                          ref={el => { fileRefs.current[key] = el; }}
                          type="file"
                          accept={DOC_ACCEPT}
                          className="hidden"
                          onChange={e => {
                            const file = e.target.files?.[0];
                            if (file) handleUpload(key, file);
                            e.target.value = "";
                          }}
                        />
                        <Button
                          size="sm"
                          variant={hasDoc ? "ghost" : "outline"}
                          className="shrink-0"
                          disabled={uploadingType === key}
                          onClick={() => fileRefs.current[key]?.click()}
                        >
                          <Upload />
                          {uploadingType === key ? "Uploading…" : uploaded.some(d => d.reviewedAt) ? "New version" : hasDoc ? "Add another" : "Upload"}
                        </Button>
                      </div>
                      {/* Uploaded file list */}
                      {uploaded.map(doc => (
                        <div key={doc.id} className="flex items-center justify-between gap-2 text-[0.9375rem]">
                          <a href={doc.url} target="_blank" rel="noreferrer" className={`${textButton} min-w-0 gap-1.5`}>
                            <ExternalLink className="h-4 w-4 shrink-0" />
                            <span className="truncate">{doc.fileName}</span>
                          </a>
                          {renterMayDelete(doc) ? (
                            <button
                              className="grid h-11 w-11 shrink-0 place-items-center text-destructive hover:bg-danger-soft"
                              onClick={() => deleteMut.mutate(doc.id)}
                              title="Remove"
                              aria-label={`Remove ${doc.fileName}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          ) : <Badge variant="success" className="shrink-0">Reviewed</Badge>}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Submit for review */}
            {!dataLoading && (() => {
              const status = company?.docsStatus ?? "not_submitted";
              if (status === "submitted") {
                return (
                  <Notice tone="info" className="mt-4">
                    Submitted for review. {agreementComing && "The next email from us is your rental agreement to sign. "}To change a document, upload a new file and submit again.
                  </Notice>
                );
              }
              if (status === "reviewed") {
                return <Notice tone="success" className="mt-4">Documents reviewed and approved. To change one, upload a new version and submit it for review.</Notice>;
              }
              return (
                <div className="mt-4">
                  <Button
                    variant="outline"
                    className="w-full"
                    disabled={missing.length > 0 || submitDocsMut.isPending}
                    onClick={() => submitDocsMut.mutate()}
                  >
                    {submitDocsMut.isPending ? "Submitting…" : "Submit Documents for Review"}
                  </Button>
                  {missing.length > 0 && (
                    <p className="mt-2 text-center text-sm text-muted-foreground">
                      Upload your {docList(missing)} to submit.
                    </p>
                  )}
                </div>
              );
            })()}
          </Panel>}

          {/* All other uploaded docs */}
          {docs.filter(d => !DOC_TYPES.some(t => t.key === d.type)).length > 0 && (
            <Panel title="Other Documents">
              <div className="space-y-2">
                {docs.filter(d => !DOC_TYPES.some(t => t.key === d.type)).map(doc => (
                  <div key={doc.id} className="min-w-0">
                    <p className="text-sm text-muted-foreground">{docLabel(doc.type)}</p>
                    <a href={doc.url} target="_blank" rel="noreferrer" className={`${textButton} max-w-full gap-1.5`}>
                      <ExternalLink className="h-4 w-4 shrink-0" />
                      <span className="truncate">{doc.fileName}</span>
                    </a>
                  </div>
                ))}
              </div>
            </Panel>
          )}

          {/* Support */}
          <Panel title="Need Help?">
            <p className="mb-1 text-[0.9375rem]">Contact Deluxe Logistics for questions about your rental, documents, or payments.</p>
            {PHONE_HREF && (
              <p>
                <a href={PHONE_HREF} className={`${textButton} gap-1.5 text-xl`}><Phone className="h-5 w-5" /> {COMPANY.phone}</a>
              </p>
            )}
            <a href={`mailto:${COMPANY.email}`} className={`${textButton} gap-1.5`}>
              <Mail className="h-4 w-4" /> {COMPANY.email}
            </a>
          </Panel>
        </div>
      </div>
    </PageShell>
  );
}
