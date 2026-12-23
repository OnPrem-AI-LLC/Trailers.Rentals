import { useEffect, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { Notice, Panel } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import FirstPaymentLines from "@/components/first-payment-lines";
import { AdminPage, AuditList, CAPTION, DANGER_OUTLINE, INSET, NATIVE_SELECT, RentalStatusBadge, humanize, type StatusVariant } from "@/components/admin/kit";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { SERVICE_PLAN, formatCents } from "@shared/pricing";
import { DELETABLE_APPLICATION_STATUSES, canBeSigned, holdReason, isClosed } from "@shared/rental-rules";
import { formatUnitLabel } from "@shared/trailer-format";
import DocumentRow from "@/components/admin/document-row";
import { docList, hasMcNumber, missingDocs, requiredDocs } from "@shared/documents";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import { CheckCircle, XCircle, HelpCircle, FileCheck, RefreshCw, Shield, Info, Truck, User, Phone, StickyNote, Edit, Loader2, Send, Archive, Trash2 } from "lucide-react";
import type { Rental, RentalApplication, AdminNote, AuditLog, Company, Document } from "@shared/schema";

const STATUS_VARIANT: Record<string, StatusVariant> = {
  pending: "warning",
  approved: "success",
  rejected: "destructive",
  needs_info: "info",
};

const STATUS_LABELS: Record<string, string> = {
  pending: "Pending Review",
  approved: "Approved",
  rejected: "Rejected",
  needs_info: "Needs Info",
};

function formatDate(ts: string | Date): string {
  return new Date(ts).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

interface SaferCarrier {
  dotNumber?: string;
  legalName?: string;
  dbaName?: string;
  allowedToOperate?: string;
  bipdInsuranceOnFile?: number;
  cargoInsuranceOnFile?: number;
  safetyRating?: string;
  safetyRatingDate?: string;
  operatingStatus?: string;
  totalDrivers?: number;
  totalPowerUnits?: number;
  entityType?: string;
  mcNumber?: string;
  dotStatus?: string;
  mcAuthority?: string;
}

interface SaferResult {
  success: boolean;
  carrier?: SaferCarrier;
  error?: string;
  source: "fmcsa_api" | "unavailable";
}

/** The MC number FMCSA has, for an applicant who left it out. */
function mcFromSafer(saferData?: string | null): string | undefined {
  try {
    const mc = (JSON.parse(saferData ?? "null") as SaferResult | null)?.carrier?.mcNumber;
    return hasMcNumber(mc) ? mc : undefined;
  } catch {
    return undefined;
  }
}

function SaferPanel({ saferData, onRefresh, refreshing }: { saferData?: string | null; onRefresh: () => void; refreshing: boolean }) {
  let result: SaferResult | null = null;
  try { if (saferData) result = JSON.parse(saferData) as SaferResult; } catch { /* ignore */ }

  if (!result) {
    return (
      <Panel title="FMCSA SAFER Data" action={<Button variant="ghost" size="sm" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw className={refreshing ? "animate-spin" : ""} />
            {refreshing ? "Looking up..." : "Run Lookup"}
          </Button>}>
        <p className="text-[0.9375rem]">SAFER lookup pending.</p>
      </Panel>
    );
  }

  if (!result.success) {
    return (
      <Panel title="FMCSA SAFER Data" action={<Button variant="ghost" size="sm" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw className={refreshing ? "animate-spin" : ""} />
            Retry
          </Button>}>
        <Notice tone="warning" title="Lookup unavailable">
          <p>{result.error}</p>
          {result.source === "unavailable" && (
            <p className="mt-2 text-sm">
              Set the <code className="break-all bg-card px-1">FMCSA_API_KEY</code> environment variable to enable automatic SAFER lookups.
              Register at <a href="https://ai.fmcsa.dot.gov/SMS/Tools/Downloads.aspx" target="_blank" rel="noreferrer" className="font-semibold text-primary underline underline-offset-2">ai.fmcsa.dot.gov</a>.
            </p>
          )}
        </Notice>
      </Panel>
    );
  }

  const c = result.carrier!;
  const allowed = c.allowedToOperate === "Y";
  const safetyColor = c.safetyRating === "Satisfactory"
    ? "text-success"
    : c.safetyRating === "Conditional"
    ? "text-warning"
    : c.safetyRating === "Unsatisfactory"
    ? "text-destructive"
    : "text-muted-foreground";

  return (
    <Panel title="FMCSA SAFER Data" action={<Button variant="ghost" size="sm" onClick={onRefresh} disabled={refreshing}>
          <RefreshCw className={refreshing ? "animate-spin" : ""} />
          Refresh
        </Button>}>

      <div className="mb-3 grid gap-2 sm:grid-cols-2">
        <div className={`flex items-center gap-2 px-3 py-2 ${allowed ? "bg-success-soft border border-success" : "bg-danger-soft border border-destructive"}`}>
          {allowed ? <CheckCircle className="w-4 h-4 text-success" /> : <XCircle className="w-4 h-4 text-destructive" />}
          <div>
            <div className={CAPTION}>DOT Authority Status</div>
            <div className={`font-bold ${allowed ? "text-success" : "text-destructive"}`}>
              {allowed ? "Authorized to Operate" : "NOT Authorized"}
            </div>
          </div>
        </div>
        {c.safetyRating && (
          <div className="flex items-center gap-2 border border-border bg-background px-3 py-2">
            <Shield className={`w-4 h-4 ${safetyColor}`} />
            <div>
              <div className={CAPTION}>Safety Rating</div>
              <div className={`font-bold ${safetyColor}`}>{c.safetyRating}</div>
            </div>
          </div>
        )}
      </div>

      <table className="w-full text-sm">
        <tbody className="divide-y divide-border">
          {([
            ["Legal Name", c.legalName],
            c.dbaName ? ["DBA Name", c.dbaName] : null,
            ["DOT Number", c.dotNumber],
            c.mcNumber ? ["MC Number", c.mcNumber] : null,
            ["Entity Type", c.entityType],
            ["DOT Operating Status", c.operatingStatus],
            c.mcAuthority ? ["MC Authority Status", c.mcAuthority] : null,
            c.totalPowerUnits != null ? ["Power Units", String(c.totalPowerUnits)] : null,
            c.totalDrivers != null ? ["Total Drivers", String(c.totalDrivers)] : null,
            c.bipdInsuranceOnFile != null ? ["BIPD Insurance", `$${c.bipdInsuranceOnFile.toLocaleString()}`] : null,
            c.cargoInsuranceOnFile != null ? ["Cargo Insurance", `$${c.cargoInsuranceOnFile.toLocaleString()}`] : null,
            c.safetyRatingDate ? ["Safety Rating Date", c.safetyRatingDate] : null,
          ] as ([string, string | undefined] | null)[])
            .filter((row): row is [string, string | undefined] => row !== null && !!row[1])
            .map(([label, value]) => (
              <tr key={label}>
                <td className="w-40 py-1.5 pr-3 align-top text-muted-foreground">{label}</td>
                <td className="break-words py-1.5 font-bold">{value}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </Panel>
  );
}

function InfoRow({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div className="min-w-0">
      <p className={CAPTION}>{label}</p>
      <p className="break-words font-semibold">{value}</p>
    </div>
  );
}

const EMPTY_RENTAL_FORM = {
  // null until the admin picks; the application's trailer is used until then
  trailerId: null as string | null,
  // null until the admin types; the trailer's list price is used until then
  monthlyRate: null as string | null,
  rateReason: "",
  servicePlan: false,
};

export default function AdminRequestDetail() {
  const { id } = useParams();
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [needsInfoOpen, setNeedsInfoOpen] = useState(false);
  const [needsInfoMsg, setNeedsInfoMsg] = useState("");
  const [noteBody, setNoteBody] = useState("");
  const [noteShared, setNoteShared] = useState(false);
  const [editCompanyOpen, setEditCompanyOpen] = useState(false);
  // "approve" also marks the documents reviewed and sends the agreement
  const [rentalDialog, setRentalDialog] = useState<"create" | "approve" | null>(null);
  const [rentalForm, setRentalForm] = useState(EMPTY_RENTAL_FORM);
  const [companyForm, setCompanyForm] = useState<{
    name: string; ownerName: string; authorizedUser: string; email: string;
    phone: string; address: string; mcNumber: string; dotNumber: string; driverLicenseNumber: string;
  }>({ name: "", ownerName: "", authorizedUser: "", email: "", phone: "", address: "", mcNumber: "", dotNumber: "", driverLicenseNumber: "" });

  useEffect(() => {
    if (!authLoading && (!user || user.role !== "admin")) navigate(loginPath());
  }, [user, authLoading, navigate]);

  // `documents`: certificates attached to the application, until approval makes them the company's
  type ApplicationDetail = RentalApplication & { documents: Document[]; trailerName: string | null };
  const { data: app, isLoading } = useQuery<ApplicationDetail>({
    queryKey: ["/api/admin/applications", id],
    queryFn: async () => {
      const res = await fetch(`/api/admin/applications/${id}`, { credentials: "include" });
      if (!res.ok) throw new Error("Not found");
      return res.json() as Promise<ApplicationDetail>;
    },
    enabled: !!id && !!user && user.role === "admin",
    refetchOnMount: "always",
  });

  const { data: notes } = useQuery<AdminNote[]>({
    queryKey: ["/api/admin/notes", "rental_application", id],
    queryFn: async () => {
      const res = await fetch(`/api/admin/notes/rental_application/${id}`, { credentials: "include" });
      return res.json() as Promise<AdminNote[]>;
    },
    enabled: !!id && !!user && user.role === "admin",
  });

  const { data: auditLogs } = useQuery<AuditLog[]>({
    queryKey: ["/api/admin/audit", "rental_application", id],
    queryFn: async () => {
      const res = await fetch(`/api/admin/audit/rental_application/${id}`, { credentials: "include" });
      return res.json() as Promise<AuditLog[]>;
    },
    enabled: !!id && !!user && user.role === "admin",
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["/api/admin/applications", id] });
    qc.invalidateQueries({ queryKey: ["/api/admin/applications"] });
    qc.invalidateQueries({ queryKey: ["/api/admin/notes", "rental_application", id] });
    qc.invalidateQueries({ queryKey: ["/api/admin/audit", "rental_application", id] });
  };

  type Saved = { emailSent: boolean };
  const saveAndEmail = async (action: string, body: object): Promise<Saved> =>
    (await apiRequest("POST", `/api/admin/applications/${id}/${action}`, body)).json();
  const toastSaved = ({ emailSent }: Saved, sent: string, whatNext: string) => toast(emailSent
    ? { title: sent }
    : { title: "Saved, but the email was not sent", description: `${whatNext} The reason is in the email log.`, variant: "destructive" });

  const approveMut = useMutation({
    mutationFn: () => saveAndEmail("approve", {}),
    onSuccess: (saved) => {
      toastSaved(saved, "Application approved, renter notified by email", "The application is approved. Use Resend Invite below, or contact the renter.");
      invalidate();
      qc.invalidateQueries({ queryKey: ["/api/admin/companies"] });
    },
    onError: (err: Error) => toast({ title: "Not approved", description: serverMessage(err, "Please try again."), variant: "destructive" }),
  });

  const rejectMut = useMutation({
    mutationFn: (reason: string) => saveAndEmail("reject", { reason }),
    onSuccess: (saved) => { toastSaved(saved, "Application rejected, renter notified by email", "The application is rejected. Tell the renter another way."); setRejectOpen(false); invalidate(); },
    onError: () => toast({ title: "Failed to reject", variant: "destructive" }),
  });

  const needsInfoMut = useMutation({
    mutationFn: (message: string) => saveAndEmail("needs-info", { message }),
    onSuccess: (saved) => { toastSaved(saved, "Questions sent to renter by email", "The questions are saved. Send them again later, or contact the renter."); setNeedsInfoOpen(false); setNeedsInfoMsg(""); invalidate(); },
    onError: () => toast({ title: "Failed to send", variant: "destructive" }),
  });

  const coiMut = useMutation({
    mutationFn: () => apiRequest("POST", `/api/admin/applications/${id}/coi-request`, {}),
    onSuccess: () => { toast({ title: "COI request sent to renter by email" }); invalidate(); },
    onError: (err: Error) => toast({ title: "Not sent", description: serverMessage(err, "Please try again."), variant: "destructive" }),
  });

  const saferRefreshMut = useMutation({
    mutationFn: () => apiRequest("POST", `/api/admin/applications/${id}/safer-refresh`, {}),
    onSuccess: () => { toast({ title: "SAFER data refreshed" }); invalidate(); },
    onError: () => toast({ title: "SAFER lookup failed", variant: "destructive" }),
  });

  const addNoteMut = useMutation({
    mutationFn: (body: string) =>
      apiRequest("POST", "/api/admin/notes", {
        body,
        isShared: noteShared,
        entityType: "rental_application",
        entityId: id,
      }),
    onSuccess: () => { setNoteBody(""); setNoteShared(false); invalidate(); },
    onError: () => toast({ title: "Failed to save note", variant: "destructive" }),
  });

  // Company profile (only after approval when companyId is available)
  const { data: companyProfile, isLoading: companyLoading } = useQuery<{
    company: Company; documents: Document[];
    account: { state: "none" | "invited" | "active" | "deactivated"; inviteExpiresAt: string | null };
  }>({
    queryKey: ["/api/admin/companies", app?.companyId],
    queryFn: async () => {
      const res = await fetch(`/api/admin/companies/${app!.companyId}`, { credentials: "include" });
      if (!res.ok) throw new Error("Not found");
      return res.json();
    },
    enabled: !!app?.companyId && !!user && user.role === "admin",
    refetchOnMount: "always", // the renter may have submitted documents since
  });

  const updateCompanyMut = useMutation({
    mutationFn: (data: typeof companyForm) =>
      apiRequest("PATCH", `/api/admin/companies/${app?.companyId}`, data),
    onSuccess: () => {
      toast({ title: "Company profile updated" });
      setEditCompanyOpen(false);
      qc.invalidateQueries({ queryKey: ["/api/admin/companies", app?.companyId] });
      qc.invalidateQueries({ queryKey: ["/api/admin/audit/company", app?.companyId] });
    },
    onError: () => toast({ title: "Failed to update company", variant: "destructive" }),
  });

  const refreshCompany = () => {
    qc.invalidateQueries({ queryKey: ["/api/admin/companies", app?.companyId] });
    qc.invalidateQueries({ queryKey: ["/api/admin/audit/company", app?.companyId] });
  };

  // The submission on this screen; the server refuses it when a file changed since.
  const reviewDocsMut = useMutation({
    mutationFn: () => apiRequest("POST", `/api/admin/companies/${app?.companyId}/documents/review`, { docsSubmittedAt: companyProfile?.company.docsSubmittedAt }),
    onSuccess: () => toast({ title: "Documents marked reviewed" }),
    onError: (err: unknown) => toast({ title: "Not marked reviewed", description: serverMessage(err, "Please try again."), variant: "destructive" }),
    onSettled: refreshCompany,
  });

  type CompanyAuditLog = { id: string; actionType: string; description: string; createdAt: string; isAdminEntry: boolean; actorName: string };
  const { data: companyAuditData } = useQuery<{ logs: CompanyAuditLog[]; total: number }>({
    queryKey: ["/api/admin/audit/company", app?.companyId],
    queryFn: async () => {
      const res = await fetch(`/api/admin/audit?entityType=company&entityId=${app!.companyId}&limit=50`, { credentials: "include" });
      if (!res.ok) return { logs: [], total: 0 };
      return res.json();
    },
    enabled: !!app?.companyId && !!user && user.role === "admin",
  });

  // Linked rentals (only when application is approved and has a companyId)
  type EnrichedRental = Rental & { trailerName: string; trailerVin: string | null };
  const { data: linkedRentals, refetch: refetchRentals } = useQuery<EnrichedRental[]>({
    queryKey: ["/api/admin/rentals", "company", app?.companyId],
    queryFn: async (): Promise<EnrichedRental[]> => {
      const res = await fetch(`/api/admin/rentals?companyId=${app!.companyId}&archived=all`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json() as Promise<EnrichedRental[]>;
    },
    enabled: !!app?.companyId && app?.status === "approved" && !!user && user.role === "admin",
    refetchOnMount: "always",
  });

  const sendAgreementMut = useMutation({
    mutationFn: (rentalId: string) =>
      apiRequest("POST", `/api/admin/rentals/${rentalId}/send-agreement`, {}),
    onSuccess: () => {
      toast({ title: "Agreement sent", description: "The renter has been emailed a link to sign their agreement." });
      refetchRentals();
    },
    onError: (err: Error) => toast({ title: "Failed to send agreement", description: serverMessage(err, "Please try again."), variant: "destructive" }),
  });

  // Available trailers for "Create Rental" picker
  type TrailerOption = { id: string; vin: string; type: string; make: string | null; model: string | null; year: string | null; unitNumber: string | null; status: string; priceMonthly: number; heldBy: { id: string; status: string; companyName: string } | null };
  const { data: allTrailers } = useQuery<TrailerOption[]>({
    queryKey: ["/api/admin/trailers"],
    queryFn: async () => {
      const res = await fetch("/api/admin/trailers", { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: rentalDialog !== null && !!user && user.role === "admin",
  });

  // The dialog starts from the application: its trailer, at list price.
  const trailerOptions = allTrailers?.filter((t) => t.status === "available" && !t.heldBy) ?? [];
  const requestedHold = allTrailers?.find((t) => t.id === app?.trailerId)?.heldBy;
  const requestedUnavailable = !!allTrailers && !!app && !trailerOptions.some((t) => t.id === app.trailerId);
  const selectedTrailer = trailerOptions.find((t) => t.id === (rentalForm.trailerId ?? app?.trailerId));
  const listPrice = selectedTrailer?.priceMonthly ?? null;
  const rateText = rentalForm.monthlyRate ?? (listPrice !== null ? (listPrice / 100).toFixed(2) : "");
  const rate = Math.round(parseFloat(rateText) * 100);
  const rateValid = Number.isFinite(rate) && rate > 0;
  const rateDiffers = rateValid && listPrice !== null && rate !== listPrice;

  const openRentalDialog = (mode: "create" | "approve") => {
    setRentalForm({ ...EMPTY_RENTAL_FORM, servicePlan: !!app?.servicePlan });
    setRentalDialog(mode);
  };

  const rentalTerms = () => {
    if (!selectedTrailer) throw new Error("Select a trailer");
    return {
      trailerId: selectedTrailer.id,
      monthlyRate: rate,
      ...(rateDiffers ? { rateReason: rentalForm.rateReason.trim() } : {}),
      servicePlanMonthly: rentalForm.servicePlan ? SERVICE_PLAN.monthlyCents : 0,
    };
  };

  // This application's own rental, if it has one that is still open. Approving
  // the documents uses it instead of creating a second one.
  const openRental = linkedRentals?.find((r) => r.applicationId === id && !isClosed(r));

  const approveDocsMut = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/applications/${id}/approve-documents`, {
        docsSubmittedAt: companyProfile?.company.docsSubmittedAt,
        ...(openRental ? {} : rentalTerms()),
      });
      return res.json() as Promise<{ emailSent: boolean | null }>;
    },
    onSuccess: ({ emailSent }) => {
      setRentalDialog(null);
      if (emailSent === false) {
        toast({ title: "Documents approved, but the email was not sent", description: "The rental is ready. Send the agreement again from Linked Rentals.", variant: "destructive" });
      } else {
        toast({ title: "Documents approved", description: emailSent ? "The renter was emailed the agreement to sign." : undefined });
      }
    },
    onError: (err: Error) => toast({ title: "Not approved", description: serverMessage(err, "Please try again."), variant: "destructive" }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["/api/admin/companies", app?.companyId] });
      qc.invalidateQueries({ queryKey: ["/api/admin/audit/company", app?.companyId] });
      qc.invalidateQueries({ queryKey: ["/api/admin/rentals"] });
      qc.invalidateQueries({ queryKey: ["/api/admin/trailers"] });
    },
  });

  const resendInviteMut = useMutation({
    mutationFn: () => apiRequest("POST", `/api/admin/companies/${app?.companyId}/resend-invite`, {}),
    onSuccess: () => {
      toast({ title: "Invite sent", description: "The new link works for 48 hours. Earlier links no longer work." });
      qc.invalidateQueries({ queryKey: ["/api/admin/companies", app?.companyId] });
      qc.invalidateQueries({ queryKey: ["/api/admin/audit/company", app?.companyId] });
    },
    onError: (err: Error) => toast({ title: "Invite not sent", description: serverMessage(err, "Please try again."), variant: "destructive" }),
  });

  const archiveMut = useMutation({
    mutationFn: (archive: boolean) => apiRequest("POST", `/api/admin/applications/${id}/${archive ? "archive" : "unarchive"}`, {}),
    onSuccess: (_res, archive) => { toast({ title: archive ? "Application archived" : "Application is back in the main list" }); invalidate(); },
    onError: (err: Error) => toast({ title: "Not changed", description: serverMessage(err, "Please try again."), variant: "destructive" }),
  });

  const deleteMut = useMutation({
    mutationFn: () => apiRequest("DELETE", `/api/admin/applications/${id}`),
    onSuccess: () => {
      toast({ title: "Application deleted" });
      navigate("/admin/requests");
      qc.removeQueries({ queryKey: ["/api/admin/applications", id] });
      qc.invalidateQueries({ queryKey: ["/api/admin/applications"] });
    },
    onError: (err: Error) => toast({ title: "Not deleted", description: serverMessage(err, "Please try again."), variant: "destructive" }),
  });

  const createRentalMut = useMutation({
    mutationFn: async () => apiRequest("POST", "/api/admin/rentals", { applicationId: app?.id, companyId: app?.companyId, ...rentalTerms() }),
    onSuccess: () => {
      toast({ title: "Rental created", description: "You can now send the rental agreement." });
      setRentalDialog(null);
      setRentalForm(EMPTY_RENTAL_FORM);
      qc.invalidateQueries({ queryKey: ["/api/admin/trailers"] });
      refetchRentals();
    },
    onError: (err: Error) => toast({ title: "Failed to create rental", description: serverMessage(err, "Please try again."), variant: "destructive" }),
  });

  if (authLoading || user?.role !== "admin") {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  if (isLoading) {
    return (
      <PageShell footer={false} className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-32" />
        <Skeleton className="h-48" />
      </PageShell>
    );
  }

  if (!app) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <p className="text-muted-foreground">Application not found.</p>
          <Button asChild variant="outline" className="mt-4"><Link href="/admin/requests">Back to requests</Link></Button>
        </div>
      </div>
    );
  }

  const isPending = app.status === "pending" || app.status === "needs_info";

  return (
    <AdminPage
      title={app.companyName}
      back={{ href: "/admin/requests", label: "Applications" }}
      tag={<Badge variant={STATUS_VARIANT[app.status] ?? "secondary"} className="text-lg">{STATUS_LABELS[app.status] ?? app.status}</Badge>}
      actions={
        // Phone: the decision, then the questions, then delete on a line of its own.
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
          {isPending && (
            <>
              <Button
                size="sm"
                onClick={() => approveMut.mutate()}
                disabled={approveMut.isPending}
              >
                <CheckCircle />
                {approveMut.isPending ? "Approving..." : "Approve"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={DANGER_OUTLINE}
                onClick={() => setRejectOpen(true)}
              >
                <XCircle />
                Reject
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setNeedsInfoOpen(true)}
                disabled={needsInfoMut.isPending}
              >
                <HelpCircle />
                Request Info
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => coiMut.mutate()}
                disabled={coiMut.isPending}
              >
                <FileCheck />
                {coiMut.isPending ? "Sending..." : "Send COI Request"}
              </Button>
            </>
          )}
            {!isPending && (
              <Button size="sm" variant="outline" disabled={archiveMut.isPending} onClick={() => archiveMut.mutate(!app.archivedAt)}>
                <Archive /> {app.archivedAt ? "Unarchive" : "Archive"}
              </Button>
            )}
            {DELETABLE_APPLICATION_STATUSES.includes(app.status) && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button size="sm" variant="ghost" className="text-destructive underline underline-offset-4 hover:bg-danger-soft hover:text-destructive max-sm:col-span-2 sm:ml-6" disabled={deleteMut.isPending}>
                    <Trash2 /> {deleteMut.isPending ? "Deleting..." : "Delete"}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Delete this application for good?</AlertDialogTitle>
                    <AlertDialogDescription>
                      The application from {app.companyName} and its notes and attached files are removed and cannot be brought back; the audit log keeps a record of the deletion. It also disappears from the applicant's dashboard, and they get no email.
                      {app.companyId ? " Their company profile and account are not deleted." : ""}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Keep Application</AlertDialogCancel>
                    <AlertDialogAction onClick={() => deleteMut.mutate()}>Delete Application</AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Left column: applicant info */}
        <div className="min-w-0 space-y-5 lg:col-span-1">
          <Panel title="Company">
            <div className="space-y-3">
            <InfoRow label="Company" value={app.companyName} />
            <InfoRow label="Owner" value={app.ownerName} />
            {app.authorizedUser && <InfoRow label="Auth. User" value={app.authorizedUser} />}
            <InfoRow label="DOT" value={app.dotNumber} />
            {app.mcNumber && <InfoRow label="MC" value={app.mcNumber} />}
            </div>
          </Panel>

          <Panel title="Contact">
            <div className="space-y-3">
            <InfoRow label="Phone" value={app.phone} />
            <div>
              <p className={CAPTION}>Email</p>
              <a href={`mailto:${app.email}`} className="inline-flex min-h-11 items-center break-all font-semibold text-primary underline underline-offset-4 hover:decoration-2 md:min-h-0">{app.email}</a>
            </div>
            </div>
          </Panel>

          <Panel title="Intended Use">
            {app.trailerName && <p className="mb-1 font-bold">{app.trailerName}</p>}
            <p className="text-[0.9375rem]">{humanize(app.intendedUse)}</p>
            {app.intendedUseDetails && (
              <p className="mt-2 text-[0.9375rem]">{app.intendedUseDetails}</p>
            )}
            <p className="text-sm mt-3 pt-3 border-t border-border">
              <span className="text-muted-foreground">{SERVICE_PLAN.name}: </span>
              <span className={app.servicePlan ? "font-semibold text-success" : "font-medium"}>
                {app.servicePlan ? `Requested, ${formatCents(SERVICE_PLAN.monthlyCents)}/month` : "Not requested"}
              </span>
            </p>
          </Panel>

          {/* Renter response link (shown when needs_info and renterToken available) */}
          {app.status === "needs_info" && app.renterToken && (
            <Notice tone="info" title="Renter Response Link">
              <p>Share this link with the renter to let them respond through the site:</p>
              <code className="mt-2 block break-all bg-card px-2 py-1 text-[0.8125rem]">
                {window.location.origin}/applications/respond/{app.renterToken}
              </code>
            </Notice>
          )}

          <p className="text-sm text-muted-foreground">Submitted {formatDate(app.createdAt)}</p>
        </div>

        {/* Right column: SAFER, notes, audit */}
        <div className="min-w-0 space-y-5 lg:col-span-2">
          <SaferPanel
            saferData={app.saferData}
            onRefresh={() => saferRefreshMut.mutate()}
            refreshing={saferRefreshMut.isPending}
          />

          {app.documents.length > 0 && (
            <Panel title="Attached to the Application">
              <p className="mb-3 text-sm">
                Approving the application moves these to the renter's company. When every certificate we need is there, they are ready to review at once. Needed: {docList(requiredDocs(app))}{hasMcNumber(app.mcNumber) ? "." : " (no MC number given)."}
              </p>
              <div className="space-y-2">{app.documents.map((doc) => <DocumentRow key={doc.id} doc={doc} onRemoved={invalidate} />)}</div>
            </Panel>
          )}

          {/* Company Profile Panel — shown after approval when companyId exists */}
          {app.companyId && (
            <Panel title="Renter Company Profile" action={<Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const c = companyProfile?.company;
                    if (c) {
                      setCompanyForm({
                        name: c.name ?? "",
                        ownerName: c.ownerName ?? "",
                        authorizedUser: c.authorizedUser ?? "",
                        email: c.email ?? "",
                        phone: c.phone ?? "",
                        address: c.address ?? "",
                        mcNumber: c.mcNumber ?? "",
                        dotNumber: c.dotNumber ?? "",
                        driverLicenseNumber: c.driverLicenseNumber ?? "",
                      });
                    }
                    setEditCompanyOpen(true);
                  }}
                  disabled={companyLoading}
                >
                  <Edit />
                  Edit
                </Button>}>

              {companyLoading ? (
                <div className="space-y-2">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              ) : companyProfile ? (
                <>
                  {/* Admin-entered field indicators */}
                  {(() => {
                    let overrides: Record<string, boolean> = {};
                    try { overrides = JSON.parse(companyProfile.company.adminOverrideFields ?? "{}"); } catch { overrides = {}; }
                    const AdminBadge = ({ field }: { field: string }) =>
                      overrides[field] ? (
                        <span className="ml-1.5 border border-maroon px-1 text-xs font-bold text-primary">Admin</span>
                      ) : null;
                    return (
                      <div className="mb-5 grid grid-cols-2 gap-x-6 gap-y-3 break-words text-[0.9375rem]">
                        <div>
                          <span className={CAPTION}>Legal Name<AdminBadge field="name" /></span>
                          <p className="font-semibold">{companyProfile.company.name}</p>
                        </div>
                        <div>
                          <span className={CAPTION}>Owner<AdminBadge field="ownerName" /></span>
                          <p>{companyProfile.company.ownerName}</p>
                        </div>
                        {companyProfile.company.authorizedUser && (
                          <div className="col-span-2">
                            <span className={CAPTION}>
                              Authorized User<AdminBadge field="authorizedUser" />
                            </span>
                            <p>{companyProfile.company.authorizedUser}</p>
                          </div>
                        )}
                        {companyProfile.company.dotNumber && (
                          <div>
                            <span className={CAPTION}>
                              DOT<AdminBadge field="dotNumber" />
                            </span>
                            <p>{companyProfile.company.dotNumber}</p>
                          </div>
                        )}
                        {companyProfile.company.mcNumber && (
                          <div>
                            <span className={CAPTION}>
                              MC<AdminBadge field="mcNumber" />
                            </span>
                            <p>{companyProfile.company.mcNumber}</p>
                          </div>
                        )}
                        {companyProfile.company.phone && (
                          <div>
                            <span className={CAPTION}>
                              Phone<AdminBadge field="phone" />
                            </span>
                            <p>{companyProfile.company.phone}</p>
                          </div>
                        )}
                        {companyProfile.company.email && (
                          <div>
                            <span className={CAPTION}>
                              Email<AdminBadge field="email" />
                            </span>
                            <p>{companyProfile.company.email}</p>
                          </div>
                        )}
                        {companyProfile.company.driverLicenseNumber && (
                          <div className="col-span-2">
                            <span className={CAPTION}>
                              Driver's License<AdminBadge field="driverLicenseNumber" />
                            </span>
                            <p>{companyProfile.company.driverLicenseNumber}</p>
                          </div>
                        )}
                        {companyProfile.company.address && (
                          <div className="col-span-2">
                            <span className={CAPTION}>Address<AdminBadge field="address" /></span>
                            <p>{companyProfile.company.address}</p>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {companyProfile.account.state === "invited" && (
                    <div className="mb-5 flex items-center justify-between gap-3 flex-wrap border border-l-8 border-warning bg-warning-soft px-3 py-2">
                      <p className="text-sm">
                        The renter has not created their account yet.
                        {companyProfile.account.inviteExpiresAt ? ` Their invite ${new Date(companyProfile.account.inviteExpiresAt) < new Date() ? "expired" : "expires"} ${formatDate(companyProfile.account.inviteExpiresAt)}.` : ""}
                      </p>
                      <Button size="sm" variant="outline" disabled={resendInviteMut.isPending} onClick={() => resendInviteMut.mutate()}>
                        <Send /> {resendInviteMut.isPending ? "Sending..." : "Resend Invite"}
                      </Button>
                    </div>
                  )}

                  {/* Documents */}
                  <div className="mb-5">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h3 className="lettering text-xl">Documents on File</h3>
                        {companyProfile.company.docsStatus === "submitted" && (
                          <Badge variant="warning">Awaiting review</Badge>
                        )}
                        {companyProfile.company.docsStatus === "reviewed" && (
                          <Badge variant="success">Reviewed</Badge>
                        )}
                      </div>
                      {companyProfile.company.docsStatus === "submitted" && (
                        <div className="flex items-center gap-2 flex-wrap justify-end">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={reviewDocsMut.isPending}
                            onClick={() => reviewDocsMut.mutate()}
                            data-testid="button-mark-docs-reviewed"
                          >
                            {reviewDocsMut.isPending ? "Marking..." : "Mark reviewed only"}
                          </Button>
                          {app.status === "approved" && linkedRentals && (!openRental || openRental.status === "pending_agreement") && (
                            <Button size="sm" onClick={() => openRentalDialog("approve")}>
                              <Send /> Approve and Send Agreement
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                    {companyProfile.company.docsSubmittedAt && (
                      <p className="mb-2 text-[0.8125rem] text-muted-foreground">
                        Submitted {formatDate(companyProfile.company.docsSubmittedAt)}
                      </p>
                    )}
                    {(() => {
                      const { company, documents } = companyProfile;
                      const missing = missingDocs(documents.filter((d) => !d.isAdminOnly).map((d) => d.type), company);
                      const saferMc = mcFromSafer(app.saferData);
                      return (
                        <p className="mb-2 text-sm">
                          Needed: {docList(requiredDocs(company))}{hasMcNumber(company.mcNumber) ? "" : " (no MC number on the profile)"}.{" "}
                          {missing.length > 0 && <span className="font-semibold text-warning">Missing: {docList(missing)}.</span>}
                          {!hasMcNumber(company.mcNumber) && saferMc && (
                            <span className="mt-1 block font-semibold text-warning">
                              FMCSA lists MC {saferMc} for this carrier. If they haul for hire, add it to the profile; the certificate of authority is then needed too.
                            </span>
                          )}
                        </p>
                      );
                    })()}
                    {companyProfile.documents.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No documents uploaded yet.</p>
                    ) : (
                      <div className="space-y-2">
                        {companyProfile.documents.map(doc => (
                          <DocumentRow key={doc.id} doc={doc} onRemoved={refreshCompany} />
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Company-scoped audit log */}
                  {companyAuditData && companyAuditData.logs.length > 0 && (
                    <div>
                      <h3 className="lettering mb-1 text-xl">Company Audit Trail</h3>
                      <AuditList
                        entries={companyAuditData.logs.map(log => ({
                          id: log.id,
                          date: new Date(log.createdAt).toLocaleString(),
                          text: <>{log.description}{log.isAdminEntry && <span className="font-semibold text-primary"> (admin)</span>}</>,
                        }))}
                      />
                    </div>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">Company profile not available.</p>
              )}
            </Panel>
          )}

          {/* Linked Rentals — shown when application is approved */}
          {app.status === "approved" && (
            <Panel title="Linked Rentals" action={<Button size="sm" variant="outline" onClick={() => openRentalDialog("create")}>
                  <Truck /> Create Rental
                </Button>}>
              {!linkedRentals || linkedRentals.length === 0 ? (
                <p className="text-sm text-muted-foreground">No rentals linked to this company yet.</p>
              ) : (
                <div className="space-y-3">
                  {linkedRentals.map((rental) => (
                    <div key={rental.id} className={INSET}>
                      <div className="mb-3 flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold">{rental.trailerName}</span>
                            <span className="break-all text-[0.8125rem] text-muted-foreground">VIN: {rental.trailerVin ?? "—"}</span>
                            <Link href={`/admin/rentals/${rental.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline underline-offset-4 md:min-h-0">Open rental</Link>
                          </div>
                          <p className="mt-0.5 text-sm">
                            ${((rental.monthlyRate ?? 0) / 100).toLocaleString()}/month
                            {rental.pickupDate && (
                              <span className="ml-2">· Pickup: {new Date(rental.pickupDate).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</span>
                            )}
                          </p>
                        </div>
                        <RentalStatusBadge rental={rental} suffix={rental.archivedAt ? ", archived" : ""} />
                      </div>

                      {/* Signature info */}
                      {rental.signatureUrl && (
                        <div className="flex items-center gap-2 text-sm font-semibold text-success mb-3">
                          <CheckCircle className="h-4 w-4 shrink-0" />
                          Signed · {rental.agreementSignedAt ? new Date(rental.agreementSignedAt).toLocaleDateString() : ""}
                          <a href={rental.signatureUrl} target="_blank" rel="noreferrer" className="ml-1 inline-flex min-h-11 items-center underline underline-offset-2 md:min-h-0">View signature</a>
                        </div>
                      )}

                      {/* Only while an agreement waits for a signature */}
                      {canBeSigned(rental) && (
                        <Button
                          size="sm"
                          className="w-full sm:w-auto"
                          onClick={() => sendAgreementMut.mutate(rental.id)}
                          disabled={sendAgreementMut.isPending}
                        >
                          {sendAgreementMut.isPending ? (
                            <Loader2 className="animate-spin" />
                          ) : (
                            <Send />
                          )}
                          {sendAgreementMut.isPending ? "Sending..." : rental.agreementSentAt ? "Resend Agreement" : "Send Agreement to Renter"}
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          )}

          {/* Admin Notes / Correspondence */}
          <Panel title="Notes & Correspondence">

            {notes && notes.length > 0 ? (
              <div className="mb-4 space-y-2">
                {notes.map((note) => {
                  const isInfoReq = note.body.startsWith("[More Info Request]");
                  const isCOI = note.body.startsWith("[COI Request]");
                  const isRenterReply = note.body.startsWith("[Renter Reply]");
                  const body = note.body
                    .replace(/^\[More Info Request\]\s*/, "")
                    .replace(/^\[COI Request\]\s*/, "")
                    .replace(/^\[Renter Reply\]\s*/, "");
                  const bg = isInfoReq
                    ? "bg-info-soft border-info"
                    : isCOI
                    ? "bg-warning-soft border-warning"
                    : isRenterReply
                    ? "bg-success-soft border-success"
                    : "bg-background border-border";
                  const label = isInfoReq
                    ? "More Info Requested"
                    : isCOI
                    ? "COI Request Sent"
                    : isRenterReply
                    ? "Renter Response"
                    : null;
                  const labelColor = isInfoReq
                    ? "text-info"
                    : isCOI
                    ? "text-warning"
                    : isRenterReply
                    ? "text-success"
                    : "";
                  return (
                    <div key={note.id} className={`p-3 text-sm border ${bg}`}>
                      {label && <div className={`mb-1 text-sm font-bold ${labelColor}`}>{label}</div>}
                      <p className="whitespace-pre-line break-words text-[0.9375rem]">{body}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[0.8125rem] text-muted-foreground">
                        {formatDate(note.createdAt)}
                        <Badge variant={note.isShared ? "success" : "secondary"}>
                          {note.isShared ? "Shared with renter" : "Internal"}
                        </Badge>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground mb-4">No notes yet.</p>
            )}

            <div className="space-y-2">
              <Label htmlFor="application-note">Add a note</Label>
              <Textarea
                id="application-note"
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value)}
                placeholder={noteShared ? "Note to the renter..." : "Internal note..."}
                className="resize-none"
                rows={3}
              />
              <div className="flex items-center gap-2.5 py-1">
                <Checkbox id="note-shared" checked={noteShared} onCheckedChange={(v) => setNoteShared(v === true)} />
                <Label htmlFor="note-shared" className="cursor-pointer font-normal leading-snug">
                  Share with the renter. It shows on their dashboard; no email is sent. Unticked, only admins see it.
                </Label>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => noteBody.trim() && addNoteMut.mutate(noteBody.trim())}
                disabled={!noteBody.trim() || addNoteMut.isPending}
              >
                <StickyNote />
                Save Note
              </Button>
            </div>
          </Panel>

          {/* Audit trail */}
          <Panel title="Audit Trail">
            {auditLogs && auditLogs.length > 0 ? (
              <AuditList entries={auditLogs.map((log) => ({ id: log.id, date: formatDate(log.createdAt), text: log.description }))} />
            ) : (
              <p className="text-sm text-muted-foreground">No activity yet.</p>
            )}
          </Panel>
        </div>
      </div>

      {/* Edit Company modal */}
      <Dialog open={editCompanyOpen} onOpenChange={setEditCompanyOpen}>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit Company Profile</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-3 py-2 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label className="mb-1.5 block">Legal Company Name</Label>
              <Input value={companyForm.name} onChange={e => setCompanyForm(f => ({ ...f, name: e.target.value }))} />
            </div>
            <div>
              <Label className="mb-1.5 block">Owner Name</Label>
              <Input value={companyForm.ownerName} onChange={e => setCompanyForm(f => ({ ...f, ownerName: e.target.value }))} />
            </div>
            <div>
              <Label className="mb-1.5 block">Authorized User</Label>
              <Input value={companyForm.authorizedUser} onChange={e => setCompanyForm(f => ({ ...f, authorizedUser: e.target.value }))} />
            </div>
            <div>
              <Label className="mb-1.5 block">DOT Number</Label>
              <Input value={companyForm.dotNumber} onChange={e => setCompanyForm(f => ({ ...f, dotNumber: e.target.value }))} />
            </div>
            <div>
              <Label className="mb-1.5 block">MC Number</Label>
              <Input value={companyForm.mcNumber} onChange={e => setCompanyForm(f => ({ ...f, mcNumber: e.target.value }))} />
            </div>
            <div>
              <Label className="mb-1.5 block">Email</Label>
              <Input type="email" value={companyForm.email} onChange={e => setCompanyForm(f => ({ ...f, email: e.target.value }))} />
            </div>
            <div>
              <Label className="mb-1.5 block">Phone</Label>
              <Input value={companyForm.phone} onChange={e => setCompanyForm(f => ({ ...f, phone: e.target.value }))} />
            </div>
            <div className="sm:col-span-2">
              <Label className="mb-1.5 block">Driver's License Number</Label>
              <Input value={companyForm.driverLicenseNumber} onChange={e => setCompanyForm(f => ({ ...f, driverLicenseNumber: e.target.value }))} />
            </div>
            <div className="sm:col-span-2">
              <Label className="mb-1.5 block">Address</Label>
              <Input value={companyForm.address} onChange={e => setCompanyForm(f => ({ ...f, address: e.target.value }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditCompanyOpen(false)}>Cancel</Button>
            <Button
              onClick={() => updateCompanyMut.mutate(companyForm)}
              disabled={updateCompanyMut.isPending}
            >
              {updateCompanyMut.isPending ? <><Loader2 className="animate-spin" /> Saving…</> : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject modal */}
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject Application</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-[0.9375rem]">
              The renter will receive a rejection email. Optionally include a reason.
            </p>
            <Label>Reason (optional)</Label>
            <Textarea
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g. Unable to verify operating authority at this time."
              className="resize-none"
              rows={3}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOpen(false)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => rejectMut.mutate(rejectReason)}
              disabled={rejectMut.isPending}
            >
              {rejectMut.isPending ? "Rejecting..." : "Reject & Notify Renter"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Needs Info modal */}
      <Dialog open={needsInfoOpen} onOpenChange={setNeedsInfoOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request More Information</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <p className="text-[0.9375rem]">
              Your questions will be emailed to the applicant. They can also respond directly through the site.
            </p>
            <Label>Questions / Information Needed *</Label>
            <Textarea
              value={needsInfoMsg}
              onChange={(e) => setNeedsInfoMsg(e.target.value)}
              placeholder="e.g. Please provide your certificate of authority number and confirm your primary lanes."
              className="resize-none"
              rows={5}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNeedsInfoOpen(false)}>Cancel</Button>
            <Button
              onClick={() => needsInfoMut.mutate(needsInfoMsg.trim())}
              disabled={!needsInfoMsg.trim() || needsInfoMut.isPending}
            >
              {needsInfoMut.isPending ? "Sending..." : "Send to Renter"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create Rental Dialog */}
      <Dialog open={rentalDialog !== null} onOpenChange={(open) => !open && setRentalDialog(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{rentalDialog === "approve" ? "Approve Documents and Send Agreement" : "Create Rental"}</DialogTitle>
          </DialogHeader>
          {rentalDialog === "approve" && (
            <p className="text-[0.9375rem]">
              {openRental
                ? `This marks the documents reviewed and emails the renter the agreement for rental #${openRental.id.slice(-8).toUpperCase()}, which already exists for this application (${formatCents(openRental.monthlyRate)}/month${openRental.servicePlanMonthly > 0 ? ` plus ${SERVICE_PLAN.name}` : ""}). Open the rental to change its terms first.`
                : "This marks the documents reviewed, creates the rental below and emails the renter the agreement to sign."}
            </p>
          )}
          {!(rentalDialog === "approve" && openRental) && <div className="space-y-4 py-2">
            <div>
              <Label htmlFor="rental-trailer">Trailer</Label>
              <select
                id="rental-trailer"
                className={`mt-1.5 ${NATIVE_SELECT}`}
                value={selectedTrailer?.id ?? ""}
                onChange={(e) => setRentalForm((f) => ({ ...f, trailerId: e.target.value }))}
              >
                <option value="">Select a trailer...</option>
                {trailerOptions.map((t) => (
                  <option key={t.id} value={t.id}>
                    {formatUnitLabel(t)}, VIN {t.vin}{t.id === app?.trailerId ? " (requested)" : ""}
                  </option>
                ))}
              </select>
              {requestedUnavailable && (
                <p className="mt-1.5 text-[0.8125rem] font-semibold text-warning">{requestedHold
                  ? `The trailer on this application is held by ${holdReason(requestedHold)} (${requestedHold.companyName}). Choose another one, or cancel that rental first.`
                  : "The trailer on this application is not available. Choose another one."}</p>
              )}
            </div>
            <div>
              <Label htmlFor="rental-rate">Monthly Rate ($)</Label>
              <Input
                id="rental-rate"
                type="number"
                step="0.01"
                min="0"
                className="mt-1.5"
                value={rateText}
                onChange={(e) => setRentalForm((f) => ({ ...f, monthlyRate: e.target.value }))}
              />
              {listPrice !== null && (
                <p className="text-[0.8125rem] text-muted-foreground mt-1.5">
                  List price {formatCents(listPrice)}
                  {rateDiffers && (
                    <button type="button" className="ml-2 font-semibold text-primary underline underline-offset-2" onClick={() => setRentalForm((f) => ({ ...f, monthlyRate: null, rateReason: "" }))}>
                      Use list price
                    </button>
                  )}
                </p>
              )}
            </div>
            {rateDiffers && (
              <div>
                <Label htmlFor="rental-rate-reason">Reason for a different rate (required, logged)</Label>
                <Input
                  id="rental-rate-reason"
                  className="mt-1.5"
                  maxLength={500}
                  value={rentalForm.rateReason}
                  onChange={(e) => setRentalForm((f) => ({ ...f, rateReason: e.target.value }))}
                />
              </div>
            )}
            <div className="flex items-start gap-2.5">
              <Checkbox
                id="rental-service-plan"
                checked={rentalForm.servicePlan}
                onCheckedChange={(v) => setRentalForm((f) => ({ ...f, servicePlan: v === true }))}
                className="mt-0.5"
              />
              <Label htmlFor="rental-service-plan" className="text-sm font-normal leading-snug cursor-pointer">
                Include the {SERVICE_PLAN.name} ({formatCents(SERVICE_PLAN.monthlyCents)}/month, billed with rent; the application {app?.servicePlan ? "requested it" : "did not request it"})
              </Label>
            </div>
            {rateValid && (
              <div className="border border-input bg-background p-3">
                <FirstPaymentLines rental={{ monthlyRate: rate, servicePlanMonthly: rentalForm.servicePlan ? SERVICE_PLAN.monthlyCents : 0 }} totalLabel="First payment" />
              </div>
            )}
          </div>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setRentalDialog(null)}>Cancel</Button>
            <Button
              onClick={() => (rentalDialog === "approve" ? approveDocsMut.mutate() : createRentalMut.mutate())}
              disabled={
                createRentalMut.isPending || approveDocsMut.isPending ||
                (!(rentalDialog === "approve" && openRental) && (!selectedTrailer || !rateValid || (rateDiffers && rentalForm.rateReason.trim().length < 3)))
              }
            >
              {rentalDialog === "approve"
                ? approveDocsMut.isPending ? "Sending..." : "Approve and Send"
                : createRentalMut.isPending ? "Creating..." : "Create Rental"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AdminPage>
  );
}
