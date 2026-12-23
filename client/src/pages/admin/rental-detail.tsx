import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { useLocation, Link, useParams } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { Notice, Panel, RateLine } from "@/components/brand";
import { AdminPage, AuditList, CAPTION, DANGER_OUTLINE, EmailStatusBadge, INSET, RentalStatusBadge, RowUnit, SUCCESS_OUTLINE, humanize, withoutUnit } from "@/components/admin/kit";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import { Input } from "@/components/ui/input";
import { FileText, ExternalLink, CheckCircle, CreditCard, Clock, Download, Phone, PlusCircle, XCircle, Send, Pencil, Archive, Trash2, QrCode, RotateCcw } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import type { Rental, RentalAdjustment, Trailer, Document, AuditLog, Company, EngineHourEntry, CheckinPhoto, EmailLog } from "@shared/schema";
import { SERVICE_PLAN, firstPaymentDueCents, formatCents, monthlyTotalCents } from "@shared/pricing";
import { COMPANY, yardClock } from "@shared/constants";
import { noticeEndsAt } from "@shared/renewal";
import { AWAITING_PICKUP_LABEL, awaitingPickup, beforePickup, canBeSigned, hasPendingPrice, isClosed, isLive, needsNewSignature, neverPickedUp, noticeAt, pickupUnrecorded, reserveState, statusMoves, termsToSign, trailerIsOut } from "@shared/rental-rules";
import { REFUND_PART_LABELS, adjustmentStatus, disputeNeedsAnswer, refundDue, returnedCents } from "@shared/refund-rules";
import { formatUnitLabel, hasEngineHours } from "@shared/trailer-format";
import FirstPaymentLines from "@/components/first-payment-lines";
import CancelRentalDialog from "@/components/admin/cancel-rental-dialog";
import EditRentalDialog from "@/components/admin/edit-rental-dialog";
import DocumentRow from "@/components/admin/document-row";
import RentalNotes from "@/components/admin/rental-notes";
import ReservationPanel from "@/components/admin/reservation-panel";
import { RENTAL_STATUS_STYLES } from "@/lib/admin-rental-status";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

type TrailerInfo = Pick<Trailer, "id" | "vin" | "type" | "make" | "model" | "year" | "unitNumber" | "priceMonthly">;

interface RentalDetailData {
  rental: Rental;
  company: Company | null;
  trailer: TrailerInfo | null;
  docs: Document[];
  auditLogs: AuditLog[];
  /** Never signed or paid, as far as the database knows; Stripe is asked on delete. */
  deletable: boolean;
  account: { state: "none" | "invited" | "active" | "deactivated"; inviteExpiresAt: string | null; userId: string | null };
  stripeLinks: { customer: string | null; subscription: string | null; payment: string | null; reserveFee: string | null; overdueInvoice: string | null };
  /** Refunds and disputes Stripe reported, newest first. */
  adjustments: (RentalAdjustment & { link: string | null })[];
}

interface InvoiceData {
  nextBillingDate: string | null;
  charges: {
    id: string; amount: number; currency: string; status: string | null;
    description: string | null; createdAt: string; receiptUrl: string | null;
    amountRefunded: number; disputed: boolean;
  }[];
  invoices: {
    id: string; amount: number; currency: string; status: string | null;
    description: string; createdAt: string; invoiceUrl: string | null; pdfUrl: string | null;
  }[];
}

const QUICK_LINK = "flex min-h-11 items-center font-semibold text-primary underline underline-offset-4 hover:decoration-2";

const yardDate = (d: Date | string) => new Date(d).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: COMPANY.timeZone });

/** The one action that ends a rental whose trailer is out, so it says what it does first. */
function ConfirmReturn({ rental, busy, onConfirm }: { rental: Rental; busy: boolean; onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" disabled={busy}><CheckCircle /> Confirm Trailer Is Back</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Is the trailer at the yard?</AlertDialogTitle>
          <AlertDialogDescription>
            {rental.status === "cancelled" ? "The rental stays cancelled." : "This completes the rental."} The trailer goes to maintenance until you publish it again.
            {rental.stripeSubscriptionId ? " Monthly billing stops now, even if the renter's 30 days' notice has not run out." : ""}
            {rental.depositPaid ? " The security deposit is then waiting to be settled." : ""} The renter is emailed.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Not Yet</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Confirm Return</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function AdminRentalDetail() {
  const { id: rentalId } = useParams<{ id: string }>();
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [pendingStatus, setPendingStatus] = useState<string | null>(null);
  const [activationReason, setActivationReason] = useState("");
  const [showOfflineForm, setShowOfflineForm] = useState(false);
  const [offline, setOffline] = useState({ method: "", reference: "", reason: "" });
  const [showInvoiceForm, setShowInvoiceForm] = useState(false);
  const [invoiceAmount, setInvoiceAmount] = useState("");
  const [invoiceDesc, setInvoiceDesc] = useState("");
  // One per opened form: the server sends one invoice for it, however often the button is pressed.
  const [invoiceRequestId, setInvoiceRequestId] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  // "?cancel" comes from the waiting list on the admin home page.
  const [cancelOpen, setCancelOpen] = useState(() => new URLSearchParams(window.location.search).has("cancel"));
  const [settleNote, setSettleNote] = useState("");
  const [cancelSubConfirm, setCancelSubConfirm] = useState(false);
  const [showManualHoursForm, setShowManualHoursForm] = useState(false);
  const [manualReading, setManualReading] = useState("");
  const [manualNotes, setManualNotes] = useState("");
  const [pickupQR, setPickupQR] = useState<{ url: string; dataUrl: string } | null>(null);
  const [returnQR, setReturnQR] = useState<{ url: string; dataUrl: string } | null>(null);

  useEffect(() => {
    if (!authLoading && !user) navigate(loginPath());
  }, [user, authLoading, navigate]);

  const { data, isLoading } = useQuery<RentalDetailData>({
    queryKey: ["/api/admin/rentals", rentalId],
    queryFn: async () => {
      const res = await fetch(`/api/admin/rentals/${rentalId}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load rental");
      return res.json() as Promise<RentalDetailData>;
    },
    enabled: !!user && user.role === "admin" && !!rentalId,
    refetchOnMount: "always",
  });

  const { data: invoiceData, isLoading: invoicesLoading } = useQuery<InvoiceData>({
    queryKey: ["/api/rentals", rentalId, "invoices"],
    queryFn: async () => {
      const res = await fetch(`/api/rentals/${rentalId}/invoices`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load invoices");
      return res.json() as Promise<InvoiceData>;
    },
    enabled: !!user && user.role === "admin" && !!data?.rental?.stripeCustomerId,
  });

  const updateMut = useMutation({
    mutationFn: async (payload: Record<string, unknown>) => {
      const res = await apiRequest("PATCH", `/api/admin/rentals/${rentalId}`, payload);
      if (!res.ok) {
        const err = await res.json() as { message: string };
        throw new Error(err.message);
      }
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/rentals", rentalId] });
      qc.invalidateQueries({ queryKey: ["/api/admin/rentals"] });
      setPendingStatus(null);
      setActivationReason("");
      toast({ title: "Rental updated" });
    },
    onError: (err: Error) => toast({ title: "Update failed", description: serverMessage(err, "The rental was not changed."), variant: "destructive" }),
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["/api/admin/rentals"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/email-logs", rentalId] });
  };

  // The one-click actions: a POST, a message, a refresh.
  const actionMut = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: Record<string, unknown>; done: string }) => apiRequest("POST", path, body ?? {}),
    onSuccess: (_res, { done }) => {
      setSettleNote("");
      toast({ title: done });
    },
    onError: (err) => toast({ title: "Not done", description: serverMessage(err, "Please try again."), variant: "destructive" }),
    onSettled: refresh,
  });

  const deleteMut = useMutation({
    mutationFn: () => apiRequest("DELETE", `/api/admin/rentals/${rentalId}`),
    onSuccess: () => {
      toast({ title: "Rental deleted" });
      navigate("/admin/rentals");
      qc.removeQueries({ queryKey: ["/api/admin/rentals", rentalId] });
      qc.invalidateQueries({ queryKey: ["/api/admin/rentals"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/trailers"] });
    },
    onError: (err) => toast({ title: "Not deleted", description: serverMessage(err, "Please try again."), variant: "destructive" }),
  });

  const confirmDepositMut = useMutation({
    mutationFn: async (offlinePayment?: { method: string; reference?: string; reason: string }) => {
      const res = await apiRequest("POST", "/api/stripe/confirm-deposit", { rentalId, ...(offlinePayment ? { offline: offlinePayment } : {}) });
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/rentals", rentalId] });
      qc.invalidateQueries({ queryKey: ["/api/admin/rentals"] });
      setShowOfflineForm(false);
      setOffline({ method: "", reference: "", reason: "" });
      toast({ title: "First payment recorded", description: "The rental is active." });
    },
    onError: (err: Error) => toast({ title: "Payment not recorded", description: serverMessage(err, "The rental was not changed."), variant: "destructive" }),
  });

  const createInvoiceMut = useMutation({
    mutationFn: async ({ amount, description }: { amount: number; description: string }) => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rentalId}/create-invoice`, { amount, description, requestId: invoiceRequestId });
      if (!res.ok) {
        const err = await res.json() as { message: string };
        throw new Error(err.message);
      }
      return res.json();
    },
    onSuccess: ({ emailSent }: { emailSent?: boolean }) => {
      qc.invalidateQueries({ queryKey: ["/api/rentals", rentalId, "invoices"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/rentals", rentalId] });
      setShowInvoiceForm(false);
      setInvoiceAmount("");
      setInvoiceDesc("");
      if (emailSent === false) toast({ title: "Invoice created, not emailed", description: "Stripe did not email it. Send it from the Stripe dashboard.", variant: "destructive" });
      else toast({ title: "Invoice sent!", description: "The customer has been emailed a Stripe invoice." });
    },
    onError: (err: Error) => toast({ title: "Invoice failed", description: serverMessage(err, "No invoice was sent."), variant: "destructive" }),
  });

  const cancelSubMut = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rentalId}/cancel-subscription`, {});
      if (!res.ok) {
        const err = await res.json() as { message: string };
        throw new Error(err.message);
      }
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/rentals", rentalId] });
      setCancelSubConfirm(false);
      toast({ title: "Subscription cancelled" });
    },
    onError: (err: Error) => toast({ title: "Failed to cancel subscription", description: err.message, variant: "destructive" }),
  });

  const createSubMut = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rentalId}/create-subscription`, {});
      if (!res.ok) {
        const err = await res.json() as { message: string };
        throw new Error(err.message);
      }
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/rentals", rentalId] });
      toast({ title: "Subscription created", description: "Monthly billing is now active." });
    },
    onError: (err: Error) => toast({ title: "Failed to create subscription", description: err.message, variant: "destructive" }),
  });

  const { data: checkinPhotos = [] } = useQuery<CheckinPhoto[]>({
    queryKey: ["/api/admin/rentals", rentalId, "checkin-photos"],
    queryFn: async () => {
      const res = await fetch(`/api/admin/rentals/${rentalId}/checkin-photos`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!user && user.role === "admin" && !!rentalId,
  });

  // Engine Hours
  const { data: engineHours = [], isLoading: hoursLoading } = useQuery<EngineHourEntry[]>({
    queryKey: ["/api/rentals", rentalId, "engine-hours"],
    queryFn: async () => {
      const res = await fetch(`/api/rentals/${rentalId}/engine-hours`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load engine hours");
      return res.json();
    },
    enabled: !!user && !!rentalId,
  });

  // Email Communications for this rental
  const { data: emailLogs = [] } = useQuery<EmailLog[]>({
    queryKey: ["/api/admin/email-logs", rentalId],
    queryFn: async () => {
      const res = await fetch(`/api/admin/email-logs?entityType=rental&entityId=${rentalId}`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!user && user.role === "admin" && !!rentalId,
  });

  const requestHoursMut = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rentalId}/request-engine-hours`, {});
      if (!res.ok) { const e = await res.json() as { message: string }; throw new Error(e.message); }
      return res.json();
    },
    onSuccess: () => toast({ title: "Request sent!", description: "Renter emailed a link to submit their engine hours." }),
    onError: (err: Error) => toast({ title: "Failed to send request", description: err.message, variant: "destructive" }),
  });

  const manualEntryMut = useMutation({
    mutationFn: async (payload: { currentReading: number; notes?: string }) => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rentalId}/engine-hours/manual`, payload);
      if (!res.ok) { const e = await res.json() as { message: string }; throw new Error(e.message); }
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/rentals", rentalId, "engine-hours"] });
      setShowManualHoursForm(false);
      setManualReading("");
      setManualNotes("");
      toast({ title: "Entry logged!", description: "Manual engine hour entry saved." });
    },
    onError: (err: Error) => toast({ title: "Failed to log entry", description: err.message, variant: "destructive" }),
  });

  const billHoursMut = useMutation({
    mutationFn: async (entryId: string) => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rentalId}/engine-hours/${entryId}/bill`, {});
      if (!res.ok) { const e = await res.json() as { message: string }; throw new Error(e.message); }
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/rentals", rentalId, "engine-hours"] });
      qc.invalidateQueries({ queryKey: ["/api/rentals", rentalId, "invoices"] });
      toast({ title: "Queued for next invoice!", description: "Engine hour surcharge will appear on the customer's next billing cycle invoice." });
    },
    onError: (err: Error) => toast({ title: "Billing failed", description: err.message, variant: "destructive" }),
  });

  const genPickupQRMut = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rentalId}/generate-pickup-qr`, {});
      if (!res.ok) { const e = await res.json() as { message: string }; throw new Error(e.message); }
      return res.json() as Promise<{ token: string; url: string }>;
    },
    onSuccess: async (data) => {
      const dataUrl = await QRCode.toDataURL(data.url, { width: 240, margin: 2 });
      setPickupQR({ url: data.url, dataUrl });
    },
    onError: (err: Error) => toast({ title: "Failed to generate QR", description: err.message, variant: "destructive" }),
  });

  const genReturnQRMut = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rentalId}/generate-return-qr`, {});
      if (!res.ok) { const e = await res.json() as { message: string }; throw new Error(e.message); }
      return res.json() as Promise<{ token: string; url: string }>;
    },
    onSuccess: async (data) => {
      const dataUrl = await QRCode.toDataURL(data.url, { width: 240, margin: 2 });
      setReturnQR({ url: data.url, dataUrl });
    },
    onError: (err: Error) => toast({ title: "Failed to generate QR", description: err.message, variant: "destructive" }),
  });

  const confirmReturn = () => actionMut.mutate({ path: `/api/admin/rentals/${rentalId}/confirm-return`, done: "Return confirmed. The rental is closed" });

  if (authLoading || !user) {
    return <div className="min-h-screen bg-background flex items-center justify-center"><Skeleton className="h-8 w-48" /></div>;
  }
  if (user.role !== "admin") { navigate("/dashboard"); return null; }

  const { rental, company, trailer, docs, auditLogs, deletable, account, stripeLinks, adjustments = [] } = data ?? {};
  // Of the recorded first payment, not of an earlier one that was sent back.
  const refunded = rental?.depositPaid && rental.stripeDepositIntentId
    ? returnedCents(adjustments.filter((a) => a.paymentIntentId === rental.stripeDepositIntentId)) : 0;
  const due = rental ? refundDue(rental) : null;


  return (
    <AdminPage
      title={rental ? company?.name ?? "Unknown Company" : "Rental"}
      back={{ href: "/admin/rentals", label: "Rentals" }}
      lead={rental && (
        <span className="flex gap-3">
          {trailer && <RowUnit label={formatUnitLabel(trailer)} />}
          <span className="min-w-0 break-words">
            {trailer ? <><span className="font-bold">{withoutUnit(formatUnitLabel(trailer))}</span>, VIN {trailer.vin}</> : "Trailer details unavailable"}
            <br />Rental #{rental.id.slice(-8).toUpperCase()}
          </span>
        </span>
      )}
      tag={rental && (
        <>
          <RentalStatusBadge rental={rental} large />
          {rental.archivedAt && <Badge variant="outline">Archived</Badge>}
        </>
      )}
    >
        {isLoading || !rental ? (
          <div className="space-y-4">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            {/* Main column. On a phone both columns run into one: the renter, the controls, then the record. */}
            <div className="min-w-0 max-lg:contents max-lg:[&>*]:order-3 lg:col-span-2 lg:space-y-5">

              {/* Rental header */}
              <Panel title="Renter" className="max-lg:!order-1 [&>*:nth-child(2)]:mt-0" action={
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setEditOpen(true)}>
                    <Pencil /> {isClosed(rental) ? "Add Note" : "Edit Rental"}
                  </Button>
                  {!isClosed(rental) && (
                    <Button size="sm" variant="outline" className={DANGER_OUTLINE} onClick={() => setCancelOpen(true)}>
                      <XCircle /> Cancel Rental
                    </Button>
                  )}
                  {isClosed(rental) && (
                    <Button
                      size="sm" variant="outline" disabled={actionMut.isPending}
                      onClick={() => actionMut.mutate(rental.archivedAt
                        ? { path: `/api/admin/rentals/${rental.id}/unarchive`, done: "Rental is back in the main list" }
                        : { path: `/api/admin/rentals/${rental.id}/archive`, done: "Rental archived" })}
                    >
                      <Archive /> {rental.archivedAt ? "Unarchive" : "Archive"}
                    </Button>
                  )}
                  {deletable && (
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button size="sm" variant="outline" className={DANGER_OUTLINE} disabled={deleteMut.isPending}>
                          <Trash2 /> {deleteMut.isPending ? "Deleting…" : "Delete"}
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete this rental for good?</AlertDialogTitle>
                          <AlertDialogDescription>
                            It was never signed or paid. The rental and its notes are removed and cannot be brought back; the audit log keeps a record of the deletion. The renter gets no email, and any agreement link they were sent stops working. The trailer is free for another rental.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Keep Rental</AlertDialogCancel>
                          <AlertDialogAction onClick={() => deleteMut.mutate()}>Delete Rental</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  )}
                </div>
              }>
                {rental.paymentOverdueSince && (
                  <Notice tone="danger" className="mt-4" title={`Payment overdue${rental.overdueAmount != null ? `: ${formatCents(rental.overdueAmount)}` : ""}`}>
                    Not paid since {yardDate(rental.paymentOverdueSince)}. The renter was emailed a link to pay. This clears by itself when the invoice is paid, or voided in Stripe.
                    {stripeLinks?.overdueInvoice && <> <a href={stripeLinks.overdueInvoice} target="_blank" rel="noreferrer" className="font-bold text-primary underline underline-offset-4">Open the invoice in Stripe</a></>}
                  </Notice>
                )}
                {["held", "ended"].includes(reserveState(rental)) && <ReservationPanel rental={rental} onCancel={() => setCancelOpen(true)} />}
                {rental.status === "active" && pickupUnrecorded(rental) && (
                  <Notice tone="warning" className="mt-4" title="No pickup is on file: is the trailer out?">
                    This rental was paid before pickups started the 30 days, so it counts as started. If the renter has the trailer, set the status to In Use. If it is still at the yard, stop the monthly billing if there is any and clear the start date under Edit: the 30 days then start at the pickup, and cancelling refunds everything.
                  </Notice>
                )}
                {rental.cancelRequestedAt && beforePickup(rental) && (
                  <Notice tone="warning" className="mt-4" title="Renter asked to cancel before pickup">
                    <p>Asked on {yardClock(rental.cancelRequestedAt)}.{rental.cancelRequestNote ? ` Their note: "${rental.cancelRequestNote}"` : ""}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => setCancelOpen(true)}>{rental.depositPaid ? "Cancel and Refund" : "Cancel Rental"}</Button>
                      <Button size="sm" variant="outline" disabled={actionMut.isPending}
                        onClick={() => actionMut.mutate({ path: `/api/admin/rentals/${rental.id}/clear-cancel-request`, done: "The rental goes on" })}>
                        Keep the Rental
                      </Button>
                    </div>
                  </Notice>
                )}
                {adjustments.filter((a) => a.kind === "dispute" && disputeNeedsAnswer(a.status)).map((a) => (
                  <Notice key={a.id} tone="danger" className="mt-4" title={`The renter's bank disputes a payment of ${formatCents(a.amount)}`}>
                    Answer it in Stripe before its deadline, or it is lost.
                    {a.link && <> <a href={a.link} target="_blank" rel="noreferrer" className="font-bold text-primary underline underline-offset-4">Open the dispute in Stripe</a></>}
                  </Notice>
                ))}
                {needsNewSignature(rental) && (
                  <Notice tone="warning" className="mt-4">
                    The terms changed on {new Date(rental.agreementResignRequestedAt!).toLocaleDateString()} and the renter has not signed the new agreement yet.
                    {hasPendingPrice(rental) && ` The new price of ${formatCents(monthlyTotalCents(termsToSign(rental)))}/mo is pending renter signature. Billing stays at ${formatCents(monthlyTotalCents(rental))}/mo until it is signed.`}
                  </Notice>
                )}
                {rental.returnReportedAt && !rental.returnConfirmedAt && (isLive(rental) || trailerIsOut(rental)) && (
                  <Notice tone="warning" className="mt-4" title="Renter says the trailer is back">
                    <p>Reported {new Date(rental.returnReportedAt).toLocaleString()}. The rental and its billing go on until you confirm it is at the yard.</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <ConfirmReturn rental={rental} busy={actionMut.isPending} onConfirm={confirmReturn} />
                      <Button size="sm" variant="outline" disabled={actionMut.isPending}
                        onClick={() => actionMut.mutate({ path: `/api/admin/rentals/${rental.id}/clear-return-report`, done: "Return report cleared" })}>
                        It Is Not Back
                      </Button>
                    </div>
                  </Notice>
                )}
                {noticeAt(rental) && !rental.cancelWhenBillingEnds && isLive(rental) && (
                  <Notice tone="warning" className="mt-4">
                    {`The renter gave notice on ${yardDate(noticeAt(rental)!)}. `}
                    {`It ends on ${yardDate(rental.subscriptionEndsAt ?? noticeEndsAt(noticeAt(rental)!))}. The rental stays open until you confirm the trailer is back.`}
                  </Notice>
                )}
                {rental.cancelWhenBillingEnds && isLive(rental) && (
                  <Notice tone="warning" className="mt-4">
                    {rental.stripeSubscriptionId
                      ? `Set to end on ${rental.subscriptionEndsAt ? new Date(rental.subscriptionEndsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: COMPANY.timeZone }) : "the end of the paid period"}.`
                      : "Billing has ended. The rental closes when the trailer's return is confirmed."}
                    {rental.cancelReason ? ` Reason: ${rental.cancelReason}` : ""}
                  </Notice>
                )}
                {rental.status === "cancelled" && (
                  <p className="mt-4 text-[0.9375rem]">
                    {rental.reserveLapsedAt ? "Reservation ended unpaid; cancelled" : "Cancelled"}{rental.cancelledAt ? ` ${new Date(rental.cancelledAt).toLocaleDateString()}` : ""}.{rental.cancelReason ? ` Reason: ${rental.cancelReason}` : ""}
                    {trailerIsOut(rental) ? " The trailer has not been returned yet: confirm it under Pickup & Return below." : ""}
                  </p>
                )}

                {/* Company info grid */}
                <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-[0.9375rem]">
                  {company?.email && (
                    <div className="min-w-0 max-sm:col-span-2">
                      <dt className={CAPTION}>Email</dt>
                      <dd><a href={`mailto:${company.email}`} className="inline-flex min-h-11 items-center break-all font-semibold text-primary underline underline-offset-4 hover:decoration-2 md:min-h-0">{company.email}</a></dd>
                    </div>
                  )}
                  {company?.phone && <div><dt className={CAPTION}>Phone</dt><dd>{company.phone}</dd></div>}
                  {company?.dotNumber && <div><dt className={CAPTION}>DOT</dt><dd>{company.dotNumber}</dd></div>}
                  {company?.mcNumber && <div><dt className={CAPTION}>MC</dt><dd>{company.mcNumber}</dd></div>}
                </dl>

                {/* Dates */}
                <div className="mt-4 grid grid-cols-2 gap-3 border-t border-border pt-3 text-[0.9375rem] sm:grid-cols-3">
                  <div>
                    <div className={CAPTION}>Created</div>
                    <div>{new Date(rental.createdAt).toLocaleDateString()}</div>
                  </div>
                  {rental.agreementSignedAt && (
                    <div>
                      <div className={CAPTION}>Signed</div>
                      <div>{new Date(rental.agreementSignedAt).toLocaleDateString()}</div>
                    </div>
                  )}
                  {rental.pickupDate && (
                    <div>
                      <div className={CAPTION}>Pickup</div>
                      <div className="font-bold">{new Date(rental.pickupDate).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}</div>
                    </div>
                  )}
                  {rental.firstPaymentAt && rental.depositPaid && (
                    <div>
                      <div className={CAPTION}>Paid</div>
                      <div>{new Date(rental.firstPaymentAt).toLocaleDateString()}</div>
                    </div>
                  )}
                  {rental.startDate && (
                    <div>
                      <div className={CAPTION}>30 days started</div>
                      <div>{new Date(rental.startDate).toLocaleDateString()}</div>
                    </div>
                  )}
                  {rental.endDate && (
                    <div>
                      <div className={CAPTION}>Return due</div>
                      <div>{new Date(rental.endDate).toLocaleDateString()}</div>
                    </div>
                  )}
                </div>
              </Panel>

              {/* Payment info */}
              <Panel title="Payment">
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <div className={CAPTION}>Monthly Rate</div>
                    <div className="text-lg font-bold">${(rental.monthlyRate / 100).toLocaleString()}<span className="text-sm font-medium text-muted-foreground">/mo</span></div>
                    {hasPendingPrice(rental) && (
                      <div className="text-sm font-semibold text-warning">Pending renter signature: {formatCents(monthlyTotalCents(termsToSign(rental)))}/mo in total</div>
                    )}
                  </div>
                  {(rental.servicePlanMonthly ?? 0) > 0 && (
                    <div>
                      <div className={CAPTION}>{SERVICE_PLAN.name}</div>
                      <div className="text-lg font-bold">{formatCents(rental.servicePlanMonthly)}<span className="text-sm font-medium text-muted-foreground">/mo</span></div>
                      <div className="text-sm font-semibold">{formatCents(monthlyTotalCents(rental))} total</div>
                    </div>
                  )}
                  <div>
                    <div className={CAPTION}>First Payment</div>
                    {rental.depositPaid ? (
                      <div className="flex items-center gap-1 text-success font-semibold"><CheckCircle className="w-4 h-4" /> Paid</div>
                    ) : (
                      <div className="flex items-center gap-1 text-warning font-semibold"><Clock className="h-4 w-4" /> Not paid</div>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className={CAPTION}>Subscription</div>
                    {rental.stripeSubscriptionId ? (
                      <div className="flex items-center gap-1 font-semibold text-success"><CheckCircle className="h-4 w-4 shrink-0" /><span className="truncate">{rental.stripeSubscriptionId}</span></div>
                    ) : (
                      <div>Not set up</div>
                    )}
                  </div>
                </div>

                <div className="mt-4 pt-4 border-t border-border">
                  {!rental.depositPaid ? (
                    <FirstPaymentLines rental={rental} totalLabel="First payment due" />
                  ) : (
                    // What was collected, not what today's rate would give
                    <dl className="text-base">
                      {rental.firstPaymentAmount != null && rental.depositAmount != null && (
                        <RateLine label={`First month${rental.firstPaymentAmount > rental.depositAmount * 2 ? `, with ${SERVICE_PLAN.name}` : "'s rent"} (kept after pickup)`}>{formatCents(rental.firstPaymentAmount - rental.depositAmount)}</RateLine>
                      )}
                      <RateLine label="Refundable security deposit">{rental.depositAmount != null ? formatCents(rental.depositAmount) : "Not recorded; see the signed agreement"}</RateLine>
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 border-t-[3px] border-maroon pt-2">
                        <dt className="lettering flex items-center gap-2 text-2xl text-success"><CheckCircle className="h-5 w-5" /> First payment paid</dt>
                        {rental.firstPaymentAmount != null && <dd className="ml-auto font-display text-3xl">{formatCents(rental.firstPaymentAmount)}</dd>}
                      </div>
                      {!!rental.reserveFeeAmount && <RateLine label="Of which reserve fee, paid first">{formatCents(rental.reserveFeeAmount)}</RateLine>}
                      {refunded > 0 && <RateLine label="Gone back in Stripe so far">{formatCents(refunded)}{isClosed(rental) && due != null ? ` of ${formatCents(due)} due` : ""}</RateLine>}
                    </dl>
                  )}
                </div>

                {isClosed(rental) && rental.depositPaid && (
                  <div className="mt-4 pt-4 border-t border-border text-sm">
                    {rental.depositSettledAt ? (
                      <p className="flex items-center gap-1.5 text-success"><CheckCircle className="w-4 h-4" /> {neverPickedUp(rental) ? "First payment" : "Deposit"} settled {new Date(rental.depositSettledAt).toLocaleDateString()}</p>
                    ) : (
                      <div className="space-y-2">
                        <p className="text-sm">
                          {neverPickedUp(rental)
                            ? `The trailer was never picked up, so the whole first payment${due != null ? ` of ${formatCents(due)}` : ""} goes back${rental.reserveFeeAmount ? `, without the reserve fee of ${formatCents(rental.reserveFeeAmount)}` : ""}. Refund it in Stripe`
                            : "The deposit is still to be settled. Refund it in Stripe"}{stripeLinks?.payment ? " (link under Payment Controls)" : ""}, then record here what was done, including anything kept for damage. A refund of the full amount is recorded by itself.
                        </p>
                        {rental.status === "cancelled" && neverPickedUp(rental) && stripeLinks?.payment && (
                          <Button size="sm" disabled={actionMut.isPending}
                            onClick={() => actionMut.mutate({ path: `/api/admin/rentals/${rental.id}/retry-refund`, done: "Refunded in Stripe" })}>
                            <RotateCcw /> Refund{due != null ? ` ${formatCents(Math.max(0, due - refunded))}` : ""} in Stripe Now
                          </Button>
                        )}
                        <div className="flex flex-wrap gap-2">
                          <Input aria-label="How the deposit was settled" placeholder="e.g. Refunded in full in Stripe" maxLength={500} className="min-w-[200px] flex-1" value={settleNote} onChange={(e) => setSettleNote(e.target.value)} />
                          <Button variant="outline" disabled={actionMut.isPending || settleNote.trim().length < 3}
                            onClick={() => actionMut.mutate({ path: `/api/admin/rentals/${rental.id}/settle-deposit`, body: { note: settleNote.trim() }, done: "Deposit marked as settled" })}>
                            Mark Settled
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {rental.status === "cancelled" && rental.reserveFeeRefundDueAt && (
                  <div className="mt-4 space-y-2 border-t border-border pt-4 text-sm">
                    <p>The reserve fee{rental.reserveFeeAmount != null ? ` of ${formatCents(rental.reserveFeeAmount)}` : ""} was to be refunded with the cancellation, and Stripe has not done it. Try again here, or refund it in Stripe{stripeLinks?.reserveFee && <> (<a href={stripeLinks.reserveFee} target="_blank" rel="noreferrer" className="font-bold text-primary underline underline-offset-4">open the payment</a>)</>}. This clears by itself when it went through.</p>
                    <Button size="sm" disabled={actionMut.isPending}
                      onClick={() => actionMut.mutate({ path: `/api/admin/rentals/${rental.id}/retry-refund`, done: "Refunded in Stripe" })}>
                      <RotateCcw /> Refund the Reserve Fee Now
                    </Button>
                  </div>
                )}

                {/* Agreement link */}
                {rental.agreementUrl && (
                  <div className="mt-4 pt-4 border-t border-border">
                    <a href={rental.agreementUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-2 font-semibold text-primary underline underline-offset-4 hover:decoration-2 md:min-h-0">
                      <FileText className="h-4 w-4" /> View Signed Agreement
                    </a>
                    {rental.signedByName && (
                      <div className="mt-1 text-sm text-muted-foreground">
                        Signed by {rental.signedByName}
                      </div>
                    )}
                  </div>
                )}
              </Panel>

              {adjustments.length > 0 && (
                <Panel title="Refunds and Disputes">
                  <div className="-my-2 divide-y divide-border">
                    {adjustments.map((a) => (
                      <div key={a.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                        <div>
                          <div className="font-semibold">{a.kind === "refund" ? "Refund" : "Dispute"}: {REFUND_PART_LABELS[a.part] ?? a.part}</div>
                          <div className="text-[0.8125rem] text-muted-foreground">{new Date(a.createdAt).toLocaleDateString()}{a.reason ? `, ${a.reason.replace(/_/g, " ")}` : ""}</div>
                          <Badge className="mt-1" variant={a.status === "failed" || a.status === "lost" || disputeNeedsAnswer(a.status) ? "destructive" : a.status === "succeeded" || a.status === "won" ? "success" : "secondary"}>
                            {adjustmentStatus(a)}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="font-bold">{formatCents(a.amount)}</span>
                          {a.link && (
                            <a href={a.link} target="_blank" rel="noreferrer" title="Open in Stripe" aria-label="Open in Stripe" className="grid h-11 w-11 place-items-center text-primary hover:bg-accent">
                              <ExternalLink className="h-4 w-4" />
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </Panel>
              )}

              {/* Stripe payment history */}
              {rental.stripeCustomerId && (
                <Panel title="Payment History">
                  {invoicesLoading ? (
                    <div className="space-y-2">
                      <Skeleton className="h-10 w-full" />
                      <Skeleton className="h-10 w-full" />
                    </div>
                  ) : !invoiceData || (invoiceData.charges.length === 0 && invoiceData.invoices.length === 0) ? (
                    <p className="text-sm text-muted-foreground">No payment records found in Stripe.</p>
                  ) : (
                    <div className="-my-2 divide-y divide-border">
                      {invoiceData.charges.map(c => (
                        <div key={c.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                          <div>
                            <div className="font-semibold">{c.description ?? "Charge"}</div>
                            <div className="text-[0.8125rem] text-muted-foreground">{new Date(c.createdAt).toLocaleDateString()}</div>
                            {c.amountRefunded > 0 && <Badge className="mt-1 mr-1" variant="secondary">{c.amountRefunded >= c.amount ? "Refunded" : `${formatCents(c.amountRefunded)} refunded`}</Badge>}
                            {c.disputed && <Badge className="mt-1" variant="destructive">Disputed</Badge>}
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="font-bold">${(c.amount / 100).toLocaleString()}</span>
                            {c.receiptUrl && (
                              <a href={c.receiptUrl} target="_blank" rel="noreferrer" title="Receipt" aria-label="Open receipt" className="grid h-11 w-11 place-items-center text-primary hover:bg-accent">
                                <Download className="h-4 w-4" />
                              </a>
                            )}
                          </div>
                        </div>
                      ))}
                      {invoiceData.invoices.map(inv => (
                        <div key={inv.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                          <div>
                            <div className="font-semibold">{inv.description}</div>
                            <div className="text-[0.8125rem] text-muted-foreground">{new Date(inv.createdAt).toLocaleDateString()}</div>
                            {inv.status && (
                              <Badge
                                className="mt-1"
                                variant={inv.status === "paid" ? "success" : inv.status === "open" ? "warning" : inv.status === "void" ? "destructive" : "secondary"}
                              >
                                {inv.status}
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-3">
                            <span className={`font-bold ${inv.status === "open" ? "text-warning" : ""}`}>
                              ${(inv.amount / 100).toLocaleString()}
                            </span>
                            {inv.invoiceUrl && (
                              <a href={inv.invoiceUrl} target="_blank" rel="noreferrer" title="Invoice" aria-label="Open invoice" className="grid h-11 w-11 place-items-center text-primary hover:bg-accent">
                                <ExternalLink className="h-4 w-4" />
                              </a>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Panel>
              )}

              {/* Documents */}
              {docs && docs.length > 0 && (
                <Panel title="Documents">
                  <div className="space-y-2">
                    {docs.map(doc => <DocumentRow key={doc.id} doc={doc} onRemoved={refresh} />)}
                  </div>
                </Panel>
              )}

              <RentalNotes rentalId={rental.id} renterName={company?.name ?? "Renter"} renterUserId={account?.userId ?? null} />

              {/* QR Code Pickup / Return */}
              <Panel title="Pickup &amp; Return QR Codes">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Pickup QR */}
                  <div className="flex min-w-0 flex-col items-center gap-3 border border-border bg-background p-4">
                    <h3 className="lettering text-xl">Pickup</h3>
                    {rental?.pickupConfirmedAt ? (
                      <div className="flex flex-col items-center gap-1 text-center">
                        <CheckCircle className="w-8 h-8 text-success" />
                        <span className="font-bold text-success">Picked Up</span>
                        <span className="text-[0.8125rem] text-muted-foreground">{new Date(rental.pickupConfirmedAt).toLocaleString()}</span>
                      </div>
                    ) : pickupQR ? (
                      <>
                        <img src={pickupQR.dataUrl} alt="Pickup QR Code" className="w-40 h-40 bg-white p-1" />
                        <p className="break-all text-center text-[0.8125rem] text-muted-foreground">{pickupQR.url}</p>
                        <div className="flex flex-wrap justify-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => window.open(`/api/admin/rentals/${rental!.id}/qr/pickup`, "_blank")}
                          >
                            <Download />Download
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => genPickupQRMut.mutate()}
                            disabled={genPickupQRMut.isPending}
                          >
                            <RotateCcw />Refresh
                          </Button>
                        </div>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={genPickupQRMut.isPending}
                        onClick={() => genPickupQRMut.mutate()}
                      >
                        <QrCode />
                        {genPickupQRMut.isPending ? "Generating…" : "Generate Pickup QR"}
                      </Button>
                    )}
                  </div>

                  {/* Return QR */}
                  <div className="flex min-w-0 flex-col items-center gap-3 border border-border bg-background p-4">
                    <h3 className="lettering text-xl">Return</h3>
                    {rental?.returnConfirmedAt ? (
                      <div className="flex flex-col items-center gap-1 text-center">
                        <CheckCircle className="w-8 h-8 text-success" />
                        <span className="font-bold text-success">Returned</span>
                        <span className="text-[0.8125rem] text-muted-foreground">{new Date(rental.returnConfirmedAt).toLocaleString()}</span>
                      </div>
                    ) : returnQR ? (
                      <>
                        <img src={returnQR.dataUrl} alt="Return QR Code" className="w-40 h-40 bg-white p-1" />
                        <p className="break-all text-center text-[0.8125rem] text-muted-foreground">{returnQR.url}</p>
                        <div className="flex flex-wrap justify-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => window.open(`/api/admin/rentals/${rental!.id}/qr/return`, "_blank")}
                          >
                            <Download />Download
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => genReturnQRMut.mutate()}
                            disabled={genReturnQRMut.isPending}
                          >
                            <RotateCcw />Refresh
                          </Button>
                        </div>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={genReturnQRMut.isPending}
                        onClick={() => genReturnQRMut.mutate()}
                      >
                        <QrCode />
                        {genReturnQRMut.isPending ? "Generating…" : "Generate Return QR"}
                      </Button>
                    )}
                    {!rental.returnConfirmedAt && trailerIsOut(rental) && !rental.returnReportedAt && (
                      <ConfirmReturn rental={rental} busy={actionMut.isPending} onConfirm={confirmReturn} />
                    )}
                  </div>
                </div>
              </Panel>

              {/* Pre-Inspection Photos */}
              {checkinPhotos.length > 0 && (
                <Panel title="Pre-Inspection Photos" action={<span className="text-sm text-muted-foreground">{checkinPhotos.length} photo{checkinPhotos.length !== 1 ? "s" : ""}</span>}>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {checkinPhotos.map(photo => (
                      <a key={photo.id} href={photo.url} target="_blank" rel="noreferrer" className="flex flex-col border-2 border-maroon bg-maroon">
                        <img src={photo.url} alt={photo.label || "Pre-inspection"} className="aspect-square w-full object-cover" />
                        <div className="px-2 py-1 text-xs text-cream">
                          {photo.label ? photo.label.toUpperCase() : "INSPECTION"} · {new Date(photo.createdAt).toLocaleString()}
                        </div>
                      </a>
                    ))}
                  </div>
                </Panel>
              )}

              {/* Engine hours: reefers, and rentals that have readings from an earlier trailer */}
              {(hasEngineHours(trailer) || engineHours.length > 0) && <Panel title="Engine Hours" action={hasEngineHours(trailer) && <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={requestHoursMut.isPending}
                      onClick={() => requestHoursMut.mutate()}
                    >
                      <Send />
                      {requestHoursMut.isPending ? "Sending…" : "Request Reading"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setShowManualHoursForm((v) => !v)}
                    >
                      <PlusCircle />
                      Manual Entry
                    </Button>
                  </div>}>

                {/* Manual entry form */}
                {showManualHoursForm && (
                  <div className={`mb-4 space-y-2 ${INSET}`}>
                    <p className="text-sm">Enter the current engine hour reading from the trailer.</p>
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        min={0}
                        aria-label="Engine hour reading"
                        placeholder="e.g. 12450"
                        value={manualReading}
                        onChange={(e) => setManualReading(e.target.value)}
                        className="w-36"
                      />
                      <span className="text-[0.8125rem] text-muted-foreground">hours</span>
                    </div>
                    <Textarea
                      aria-label="Notes"
                      placeholder="Notes (optional)"
                      value={manualNotes}
                      onChange={(e) => setManualNotes(e.target.value)}
                      rows={2}
                    />
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        disabled={manualEntryMut.isPending || !manualReading}
                        onClick={() => {
                          const val = parseInt(manualReading, 10);
                          if (isNaN(val) || val < 0) {
                            toast({ title: "Invalid reading", description: "Enter a valid hour reading", variant: "destructive" });
                            return;
                          }
                          manualEntryMut.mutate({ currentReading: val, notes: manualNotes || undefined });
                        }}
                      >
                        {manualEntryMut.isPending ? "Saving…" : "Save Entry"}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => { setShowManualHoursForm(false); setManualReading(""); setManualNotes(""); }}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}

                {/* Entries list */}
                {hoursLoading ? (
                  <div className="space-y-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
                ) : engineHours.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No engine hour readings recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {engineHours.map((entry) => (
                      <div key={entry.id} className={`flex flex-wrap items-start justify-between gap-3 ${INSET}`}>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-base">{entry.currentReading.toLocaleString()} hrs</span>
                            <Badge variant={entry.entryType === "admin_manual" ? "secondary" : "info"}>
                              {entry.entryType === "admin_manual" ? "Admin" : "Renter"}
                            </Badge>
                          </div>
                          {entry.hoursUsed != null && (
                            <div className="text-[0.8125rem] text-muted-foreground mt-0.5">
                              {entry.hoursUsed} hrs used
                              {entry.calculatedCharge != null && (
                                <span className="ml-1.5 font-semibold text-warning">
                                  → ${(entry.calculatedCharge / 100).toFixed(2)} surcharge
                                </span>
                              )}
                              {entry.stripeInvoiceItemId && (
                                <span className="ml-1.5 font-semibold text-success">Billed</span>
                              )}
                            </div>
                          )}
                          {entry.notes && <div className="text-[0.8125rem] text-muted-foreground mt-0.5">"{entry.notes}"</div>}
                          <div className="text-[0.8125rem] text-muted-foreground mt-0.5">{new Date(entry.createdAt).toLocaleString()}</div>
                        </div>
                        {/* Bill button */}
                        {entry.calculatedCharge != null && entry.calculatedCharge > 0 && !entry.stripeInvoiceItemId && rental?.stripeCustomerId && (
                          <Button
                            size="sm"
                            disabled={billHoursMut.isPending}
                            onClick={() => billHoursMut.mutate(entry.id)}
                          >
                            Queue ${(entry.calculatedCharge / 100).toFixed(2)} to Next Invoice
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </Panel>}

              {/* Audit log */}
              {auditLogs && auditLogs.length > 0 && (
                <Panel title="Audit Log">
                  <AuditList entries={auditLogs.map(log => ({ id: log.id, date: new Date(log.createdAt).toLocaleString(), text: log.description }))} />
                </Panel>
              )}
            </div>

            {/* Right sidebar — admin controls */}
            <div className="min-w-0 max-lg:contents max-lg:[&>*]:order-2 lg:space-y-5">

              {/* Status update: only the moves an admin makes by hand */}
              {statusMoves(rental).length > 0 && <Panel title="Update Status">
                <div className="space-y-2">
                  {[rental.status, ...statusMoves(rental)].map(st => {
                    const info = RENTAL_STATUS_STYLES[st];
                    const isCurrent = rental.status === st;
                    const isPending = pendingStatus === st;
                    // Going active before the money is in needs a reason, asked for below
                    const needsReason = st === "active" && rental.status === "pending_payment" && !rental.depositPaid;
                    return (
                      <button
                        key={st}
                        className={`min-h-11 w-full border-2 border-primary px-3 py-2 text-left text-sm font-bold transition-colors ${
                          isCurrent
                            ? "bg-primary text-primary-foreground"
                            : "bg-card text-primary hover:bg-accent"
                        }`}
                        onClick={() => {
                          if (!isCurrent) {
                            if (isPending && !needsReason) {
                              updateMut.mutate({ status: st });
                            } else {
                              setPendingStatus(st);
                            }
                          }
                        }}
                        disabled={updateMut.isPending}
                      >
                        {isCurrent && awaitingPickup(rental) ? AWAITING_PICKUP_LABEL : info.label}
                        {isPending && !isCurrent && !needsReason && (
                          <span className="ml-2">← Click again to confirm</span>
                        )}
                        {isCurrent && <span className="ml-2 font-medium">(current)</span>}
                      </button>
                    );
                  })}
                  {pendingStatus === "active" && rental.status === "pending_payment" && !rental.depositPaid && (
                    <div className="space-y-2 border border-l-8 border-warning bg-warning-soft p-3">
                      <p className="text-sm">
                        The first payment of {formatCents(firstPaymentDueCents(rental))} has not been received. If the renter paid by check or wire, use
                        "Record offline payment" below instead. The renter can still pay it from their dashboard; monthly billing starts only once it is recorded.
                      </p>
                      <Textarea
                        aria-label="Reason for activating without payment"
                        placeholder="Reason for activating without payment"
                        value={activationReason}
                        onChange={(e) => setActivationReason(e.target.value)}
                        rows={2}
                        maxLength={500}
                      />
                      <Button
                        size="sm"
                        className="w-full"
                        disabled={updateMut.isPending || activationReason.trim().length < 3}
                        onClick={() => updateMut.mutate({ status: "active", activationReason: activationReason.trim() })}
                      >
                        Activate without payment
                      </Button>
                    </div>
                  )}
                  {pendingStatus && (
                    <button
                      className="min-h-11 w-full text-sm font-semibold text-primary underline underline-offset-4"
                      onClick={() => setPendingStatus(null)}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </Panel>}

              {/* Payment controls */}
              <Panel title="Payment Controls">
                <div className="space-y-3">
                  {rental.depositPaid ? (
                    <div className="flex items-center gap-2 font-semibold text-success">
                      <CheckCircle className="w-4 h-4" />
                      First payment recorded
                    </div>
                  ) : ["pending_payment", "active", "active_in_use"].includes(rental.status) ? (
                    <div className="space-y-2">
                      <p className="text-sm">
                        Card payments are recorded automatically. If one is missing, check Stripe. Record a check, wire or cash payment by hand.
                      </p>
                      <Button
                        size="sm"
                        className="w-full"
                        disabled={confirmDepositMut.isPending}
                        onClick={() => confirmDepositMut.mutate(undefined)}
                      >
                        <CreditCard />
                        {confirmDepositMut.isPending ? "Checking…" : "Check Stripe for payment"}
                      </Button>
                      {!showOfflineForm ? (
                        <Button size="sm" variant="outline" className="w-full" onClick={() => setShowOfflineForm(true)}>
                          Record offline payment
                        </Button>
                      ) : (
                        <div className={`space-y-2 ${INSET}`}>
                          <p className="text-sm">
                            Confirms you received the {formatCents(firstPaymentDueCents(rental))} outside Stripe. The renter's card payment page is closed, and they start monthly billing from their dashboard.
                          </p>
                          <Input aria-label="Payment method" placeholder="Method (check, wire, cash)" maxLength={60}
                            value={offline.method} onChange={(e) => setOffline((o) => ({ ...o, method: e.target.value }))} />
                          <Input aria-label="Payment reference" placeholder="Reference (optional, e.g. check number)" maxLength={120}
                            value={offline.reference} onChange={(e) => setOffline((o) => ({ ...o, reference: e.target.value }))} />
                          <Input aria-label="Reason" placeholder="Reason it was not paid online" maxLength={500}
                            value={offline.reason} onChange={(e) => setOffline((o) => ({ ...o, reason: e.target.value }))} />
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              className="flex-1"
                              disabled={confirmDepositMut.isPending || offline.method.trim().length < 2 || offline.reason.trim().length < 3}
                              onClick={() => confirmDepositMut.mutate({
                                method: offline.method.trim(),
                                reason: offline.reason.trim(),
                                ...(offline.reference.trim() ? { reference: offline.reference.trim() } : {}),
                              })}
                            >
                              Record payment
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setShowOfflineForm(false)}>Cancel</Button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-sm">
                      {rental.status === "pending_agreement"
                        ? "The first payment can be made once the renter signs the agreement."
                        : "No first payment was recorded for this rental."}
                    </p>
                  )}

                  {rental.stripeCustomerId && (
                    <div className="pt-2 border-t border-border space-y-2">
                      <div>
                        <div className={CAPTION}>Stripe Customer</div>
                        <div className="flex items-center gap-1.5">
                          <span className="min-w-0 truncate text-sm">{rental.stripeCustomerId}</span>
                          {stripeLinks?.customer && (
                            <a href={stripeLinks.customer} target="_blank" rel="noreferrer" title="Open in Stripe" aria-label="Open in Stripe" className="grid h-11 w-11 shrink-0 place-items-center text-primary hover:bg-accent md:h-8 md:w-8">
                              <ExternalLink className="h-4 w-4" />
                            </a>
                          )}
                        </div>
                      </div>
                      {rental.stripeSubscriptionId && (
                        <div>
                          <div className={CAPTION}>Monthly Subscription</div>
                          <div className="flex items-center gap-1.5">
                            <span className="min-w-0 truncate text-sm text-success">{rental.stripeSubscriptionId}</span>
                            {stripeLinks?.subscription && (
                              <a href={stripeLinks.subscription} target="_blank" rel="noreferrer" title="Open in Stripe" aria-label="Open in Stripe" className="grid h-11 w-11 shrink-0 place-items-center text-primary hover:bg-accent md:h-8 md:w-8">
                              <ExternalLink className="h-4 w-4" />
                              </a>
                            )}
                          </div>
                        </div>
                      )}
                      {rental.stripeDepositIntentId && (
                        <div>
                          <div className={CAPTION}>First Payment (rent and deposit)</div>
                          <div className="flex items-center gap-1.5">
                            <span className="min-w-0 truncate text-sm">{rental.stripeDepositIntentId}</span>
                            {stripeLinks?.payment && (
                              <a href={stripeLinks.payment} target="_blank" rel="noreferrer" title="Open in Stripe" aria-label="Open in Stripe" className="grid h-11 w-11 shrink-0 place-items-center text-primary hover:bg-accent md:h-8 md:w-8">
                              <ExternalLink className="h-4 w-4" />
                              </a>
                            )}
                          </div>
                        </div>
                      )}
                      {stripeLinks?.reserveFee && (
                        <div>
                          <div className={CAPTION}>Reserve Fee</div>
                          <a href={stripeLinks.reserveFee} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-primary underline underline-offset-4 md:min-h-0">
                            {formatCents(rental.reserveFeeAmount ?? 0)} paid <ExternalLink className="h-4 w-4" />
                          </a>
                        </div>
                      )}
                      {invoiceData?.nextBillingDate && (
                        <div>
                          <div className={CAPTION}>Next Billing Date</div>
                          <div className="font-bold">
                            {new Date(invoiceData.nextBillingDate).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: COMPANY.timeZone })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </Panel>

              {/* Admin Billing Actions */}
              {rental.stripeCustomerId && (
                <Panel title="Billing Actions">
                  <div className="space-y-3">

                    {/* One-off invoice */}
                    {!showInvoiceForm ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="w-full"
                        onClick={() => { setInvoiceRequestId(crypto.randomUUID()); setShowInvoiceForm(true); }}
                      >
                        <PlusCircle />
                        Create One-Off Invoice
                      </Button>
                    ) : (
                      <div className="space-y-2">
                        <p className="text-sm">Enter amount and description. The customer will receive an emailed Stripe invoice due in 7 days.</p>
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-medium text-muted-foreground">$</span>
                          <Input
                            type="number"
                            aria-label="Invoice amount in dollars"
                            min="1"
                            step="0.01"
                            placeholder="0.00"
                            value={invoiceAmount}
                            onChange={e => setInvoiceAmount(e.target.value)}
                            className="w-28"
                          />
                        </div>
                        <Input
                          aria-label="Invoice description"
                          placeholder="Description (e.g. Damage fee)"
                          value={invoiceDesc}
                          onChange={e => setInvoiceDesc(e.target.value)}
                          maxLength={200}
                        />
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            className="flex-1"
                            disabled={createInvoiceMut.isPending || !invoiceAmount || !invoiceDesc}
                            onClick={() => {
                              const cents = Math.round(parseFloat(invoiceAmount) * 100);
                              if (isNaN(cents) || cents < 100) {
                                toast({ title: "Invalid amount", description: "Minimum $1.00", variant: "destructive" });
                                return;
                              }
                              createInvoiceMut.mutate({ amount: cents, description: invoiceDesc });
                            }}
                          >
                            {createInvoiceMut.isPending ? "Sending…" : "Send Invoice"}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => { setShowInvoiceForm(false); setInvoiceAmount(""); setInvoiceDesc(""); }}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    )}

                    {/* Retry subscription if missing on active rental */}
                    {rental.depositPaid && !rental.stripeSubscriptionId && isLive(rental) && !rental.startDate && (
                      <p className="border-t border-border pt-2 text-sm">
                        {rental.renewalConsentAt
                          ? "Monthly billing starts by itself when the pickup is confirmed. The first charge falls 30 days later."
                          : "The renter has not agreed to monthly billing yet. They can set it up from their dashboard once the pickup is confirmed."}
                      </p>
                    )}
                    {rental.depositPaid && !rental.stripeSubscriptionId && isLive(rental) && rental.startDate && (
                      <div className="pt-2 border-t border-border">
                        <Notice tone="warning" className="mb-2">
                          No monthly subscription on file. Auto-creation may have failed. Retry below.
                        </Notice>
                        <Button
                          size="sm"
                          variant="outline"
                          className={`w-full ${SUCCESS_OUTLINE}`}
                          disabled={createSubMut.isPending}
                          onClick={() => createSubMut.mutate()}
                        >
                          {createSubMut.isPending ? "Creating…" : "Create Monthly Subscription"}
                        </Button>
                      </div>
                    )}

                    {/* Cancel subscription */}
                    {rental.stripeSubscriptionId && (
                      <div className="pt-2 border-t border-border">
                        {!cancelSubConfirm ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="w-full text-destructive hover:bg-danger-soft hover:text-destructive"
                            onClick={() => setCancelSubConfirm(true)}
                          >
                            <XCircle />
                            Cancel Monthly Subscription
                          </Button>
                        ) : (
                          <div className="space-y-2">
                            <p className="text-sm font-semibold">This immediately cancels the subscription and stops future billing. Confirm?</p>
                            <div className="flex gap-2">
                              <Button
                                size="sm"
                                variant="destructive"
                                className="flex-1"
                                disabled={cancelSubMut.isPending}
                                onClick={() => cancelSubMut.mutate()}
                              >
                                {cancelSubMut.isPending ? "Cancelling…" : "Yes, Cancel"}
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setCancelSubConfirm(false)}>
                                Keep
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </Panel>
              )}

              {/* Communications / Email Log */}
              <Panel title="Communications">
                <div className="space-y-2 mb-4">
                  {account?.state === "invited" && company && (
                    <>
                      <p className="text-sm">
                        The renter has not created their account yet.
                        {account.inviteExpiresAt ? ` Their invite ${new Date(account.inviteExpiresAt) < new Date() ? "expired" : "expires"} ${new Date(account.inviteExpiresAt).toLocaleString()}.` : ""}
                      </p>
                      <Button size="sm" variant="outline" className="w-full" disabled={actionMut.isPending}
                        onClick={() => actionMut.mutate({ path: `/api/admin/companies/${company.id}/resend-invite`, done: "Invite sent. The new link works for 48 hours" })}>
                        <Send /> Resend Invite
                      </Button>
                    </>
                  )}
                  {canBeSigned(rental) && (
                    <Button size="sm" variant="outline" className="w-full" disabled={actionMut.isPending}
                      onClick={() => actionMut.mutate({ path: `/api/admin/rentals/${rental.id}/send-agreement`, done: "Agreement sent" })}>
                      <Send /> {rental.agreementSentAt ? "Resend Agreement" : "Send Agreement"}
                    </Button>
                  )}
                  {rental.status === "pending_payment" && !rental.depositPaid && (
                    <Button size="sm" variant="outline" className="w-full" disabled={actionMut.isPending}
                      onClick={() => actionMut.mutate({ path: `/api/admin/rentals/${rental.id}/send-payment-link`, done: "Payment link sent" })}>
                      <Send /> Resend Payment Link
                    </Button>
                  )}
                </div>
                {emailLogs.length === 0 ? (
                  <p className="text-sm">No emails sent for this rental yet.</p>
                ) : (
                  <div className="space-y-2">
                    {emailLogs.map((log) => (
                      <div key={log.id} className="space-y-0.5 border border-border bg-background p-3 text-[0.8125rem]">
                        <div className="flex items-center justify-between gap-2">
                          <EmailStatusBadge status={log.status} />
                          <span className="truncate text-muted-foreground">{humanize(log.template)}</span>
                        </div>
                        <p className="truncate text-sm font-semibold">{log.subject}</p>
                        {log.sender && <p className="text-muted-foreground truncate">From: {log.sender}</p>}
                        <p className="text-muted-foreground truncate">To: {log.recipient}</p>
                        <p className="text-muted-foreground">{new Date(log.sentAt).toLocaleString()}</p>
                        {log.error && <p className={`break-words font-semibold ${log.status === "failed" ? "text-destructive" : ""}`}>{log.status === "failed" ? "Error: " : ""}{log.error}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </Panel>

              {/* Quick links */}
              <Panel title="Quick Links">
                <div className="-my-2 divide-y divide-border">
                  {rental.agreementUrl && (
                    <a href={rental.agreementUrl} target="_blank" rel="noreferrer" className={QUICK_LINK}>Signed Agreement</a>
                  )}
                  {rental.applicationId && (
                    <Link href={`/admin/requests/${rental.applicationId}`} className={QUICK_LINK}>View Application</Link>
                  )}
                  {trailer && (
                    <Link href={`/admin/inventory/${trailer.id}`} className={QUICK_LINK}>Manage Trailer</Link>
                  )}
                </div>
              </Panel>
            </div>
          </div>
        )}
      {rental && editOpen && <EditRentalDialog rental={rental} onClose={() => setEditOpen(false)} />}
      {rental && !isClosed(rental) && cancelOpen && (
        <CancelRentalDialog rental={rental} returned={refunded} onClose={() => {
          setCancelOpen(false);
          window.history.replaceState(null, "", window.location.pathname);
        }} />
      )}
    </AdminPage>
  );
}
