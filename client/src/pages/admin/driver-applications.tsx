import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { AdminPage, CAPTION, EmptyState, FilterRow, INSET, RULED, type StatusVariant } from "@/components/admin/kit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import type { DriverApplication } from "@shared/schema";

const STATUS_VARIANT: Record<string, StatusVariant> = {
  pending: "warning",
  reviewed: "info",
  interview: "default",
  hired: "success",
  rejected: "destructive",
};

const STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  reviewed: "Reviewed",
  interview: "Interview",
  hired: "Hired",
  rejected: "Rejected",
};

function ApplicationRow({ app }: { app: DriverApplication }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState(app.adminNotes ?? "");
  const [status, setStatus] = useState(app.status);

  const updateMut = useMutation({
    mutationFn: (data: { status?: string; adminNotes?: string }) =>
      apiRequest("PATCH", `/api/admin/driver-applications/${app.id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/driver-applications"] });
      toast({ title: "Application updated" });
    },
    onError: (err: Error) => {
      toast({ title: "Error", description: err.message, variant: "destructive" });
    },
  });

  function saveChanges() {
    updateMut.mutate({ status, adminNotes: notes });
  }

  const endorsements = [
    app.hasTwic && "TWIC",
    app.hasHazmat && "Hazmat",
    app.hasTanker && "Tanker",
  ].filter(Boolean);

  const posLabel = app.desiredPosition === "otr" ? "OTR" : app.desiredPosition === "regional" ? "Regional" : app.desiredPosition === "local" ? "Local" : "—";

  return (
    <div>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-4 px-4 py-3 text-left hover:bg-secondary focus-visible:-outline-offset-2"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="text-base font-bold">{app.fullName}</span>
            <Badge variant={STATUS_VARIANT[app.status] ?? "warning"}>{STATUS_LABELS[app.status] ?? app.status}</Badge>
            <span>Class {app.cdlClass} CDL — {app.cdlState}</span>
            <span>{app.yearsExperience} yr exp</span>
            {endorsements.length > 0 && <span className="font-semibold text-primary">{endorsements.join(", ")}</span>}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-sm text-muted-foreground">
            <span className="min-w-0 break-all">{app.email}</span>
            <span>{app.phone}</span>
            <span>{new Date(app.createdAt).toLocaleDateString()}</span>
          </div>
        </div>
        {open ? <ChevronUp className="h-5 w-5 shrink-0 text-primary" /> : <ChevronDown className="h-5 w-5 shrink-0 text-primary" />}
      </button>

      {open && (
        <div className="space-y-4 border-t border-border px-4 py-4">
          {/* Details grid */}
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
            <div>
              <p className={`mb-1 ${CAPTION}`}>Desired Position</p>
              <p className="font-medium">{posLabel}</p>
            </div>
            <div>
              <p className={`mb-1 ${CAPTION}`}>CDL Number</p>
              <p className="font-medium">{app.cdlNumber}</p>
            </div>
            <div>
              <p className={`mb-1 ${CAPTION}`}>Endorsements</p>
              <p className="font-medium">{endorsements.length ? endorsements.join(", ") : "None"}</p>
            </div>
          </div>

          {app.coverLetter && (
            <div>
              <p className={`mb-1 ${CAPTION}`}>Introduction</p>
              <p className={`whitespace-pre-wrap break-words text-[0.9375rem] ${INSET}`}>{app.coverLetter}</p>
            </div>
          )}

          {app.references && (
            <div>
              <p className={`mb-1 ${CAPTION}`}>References</p>
              <p className={`whitespace-pre-wrap break-words text-[0.9375rem] ${INSET}`}>{app.references}</p>
            </div>
          )}

          {/* Admin actions */}
          <div className="border-t border-border pt-4">
            <h3 className="lettering mb-3 text-xl">Admin Actions</h3>
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="flex-1">
                <p className={`mb-1 ${CAPTION}`}>Status</p>
                <Select value={status} onValueChange={setStatus}>
                  <SelectTrigger className="w-full" aria-label="Status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="reviewed">Reviewed</SelectItem>
                    <SelectItem value="interview">Interview</SelectItem>
                    <SelectItem value="hired">Hired</SelectItem>
                    <SelectItem value="rejected">Rejected</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex-[2]">
                <p className={`mb-1 ${CAPTION}`}>Admin Notes</p>
                <Textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  aria-label="Admin notes"
                  placeholder="Internal notes…"
                  className="min-h-[64px] resize-none text-sm"
                />
              </div>
            </div>
            <Button
              size="sm"
              onClick={saveChanges}
              disabled={updateMut.isPending}
              className="mt-3"
            >
              {updateMut.isPending ? <><Loader2 className="animate-spin" /> Saving…</> : "Save Changes"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminDriverApplications() {
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const [statusFilter, setStatusFilter] = useState("all");

  useEffect(() => {
    if (!authLoading && user?.role !== "admin") navigate(loginPath());
  }, [user, authLoading, navigate]);

  const { data: applications, isLoading } = useQuery<DriverApplication[]>({
    queryKey: ["/api/admin/driver-applications", statusFilter !== "all" ? statusFilter : undefined],
    queryFn: async () => {
      const url = statusFilter !== "all"
        ? `/api/admin/driver-applications?status=${statusFilter}`
        : "/api/admin/driver-applications";
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load");
      return res.json();
    },
    enabled: user?.role === "admin",
  });

  if (authLoading || user?.role !== "admin") {
    return <div className="min-h-screen bg-background flex items-center justify-center"><Skeleton className="h-8 w-48" /></div>;
  }

  const counts = applications ? {
    all: applications.length,
    pending: applications.filter((a) => a.status === "pending").length,
    interview: applications.filter((a) => a.status === "interview").length,
    hired: applications.filter((a) => a.status === "hired").length,
  } : { all: 0, pending: 0, interview: 0, hired: 0 };

  return (
    <AdminPage title="Driver Applications" lead="Review and manage driver applications">
      <FilterRow
        label="Filter by status"
        options={[
          { value: "all", label: "All", count: counts.all },
          { value: "pending", label: "Pending", count: counts.pending },
          { value: "interview", label: "Interview", count: counts.interview },
          { value: "hired", label: "Hired", count: counts.hired },
          { value: "rejected", label: "Rejected", count: applications?.filter((a) => a.status === "rejected").length ?? 0 },
        ]}
        value={statusFilter}
        onChange={setStatusFilter}
      />

      {/* Application list */}
      {isLoading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" /> Loading applications…
        </div>
      ) : !applications || applications.length === 0 ? (
        <EmptyState title="No applications yet">Applications submitted on the Jobs page will appear here.</EmptyState>
      ) : (
        <div className={RULED}>
          {applications.map((app) => (
            <ApplicationRow key={app.id} app={app} />
          ))}
        </div>
      )}
    </AdminPage>
  );
}
