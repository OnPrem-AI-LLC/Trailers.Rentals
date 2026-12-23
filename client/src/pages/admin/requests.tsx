import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { AdminPage, EmptyState, FilterRow, RULED, type StatusVariant, RowUnit, humanize, withoutUnit } from "@/components/admin/kit";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Search, ChevronRight, ArrowUpDown, Archive } from "lucide-react";
import type { RentalApplication } from "@shared/schema";

type EnrichedApplication = RentalApplication & {
  trailerType: string | null;
  trailerName: string | null;
  trailerVin: string | null;
};

const STATUS_TABS = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "needs_info", label: "Needs Info" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
];

const STATUS_VARIANT: Record<string, StatusVariant> = {
  pending: "warning",
  approved: "success",
  rejected: "destructive",
  needs_info: "info",
};

const STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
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

export default function AdminRequests() {
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const [activeTab, setActiveTab] = useState("all");
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [sortOrder, setSortOrder] = useState<"newest" | "oldest">("newest");

  // Always call hooks first — redirect in effect
  useEffect(() => {
    if (!authLoading && (!user || user.role !== "admin")) {
      navigate(loginPath());
    }
  }, [user, authLoading, navigate]);

  const { data: allApps, isLoading } = useQuery<EnrichedApplication[]>({
    queryKey: ["/api/admin/applications", "list", showArchived ? "archived" : "current"],
    queryFn: async () => {
      const res = await fetch(`/api/admin/applications${showArchived ? "?archived=only" : ""}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load applications");
      return res.json() as Promise<EnrichedApplication[]>;
    },
    enabled: !!user && user.role === "admin",
    refetchOnMount: "always",
  });

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  const counts = {
    all: allApps?.length ?? 0,
    pending: allApps?.filter(a => a.status === "pending").length ?? 0,
    needs_info: allApps?.filter(a => a.status === "needs_info").length ?? 0,
    approved: allApps?.filter(a => a.status === "approved").length ?? 0,
    rejected: allApps?.filter(a => a.status === "rejected").length ?? 0,
  };

  const filtered = (allApps ?? [])
    .filter((a) => {
      const matchTab = activeTab === "all" || a.status === activeTab;
      const q = search.toLowerCase();
      const matchSearch =
        !q ||
        a.companyName.toLowerCase().includes(q) ||
        a.dotNumber.toLowerCase().includes(q) ||
        a.email.toLowerCase().includes(q) ||
        (a.mcNumber ?? "").toLowerCase().includes(q);
      return matchTab && matchSearch;
    })
    .sort((a, b) => {
      const tA = new Date(a.createdAt).getTime();
      const tB = new Date(b.createdAt).getTime();
      return sortOrder === "newest" ? tB - tA : tA - tB;
    });

  return (
    <AdminPage
      title={showArchived ? "Archived Applications" : "Rental Applications"}
      actions={
        <Button variant="outline" size="sm" onClick={() => setShowArchived((v) => !v)}>
          <Archive /> {showArchived ? "Show Current" : "Show Archived"}
        </Button>
      }
    >
      <FilterRow
        label="Filter by status"
        options={STATUS_TABS.map((t) => ({ ...t, count: counts[t.value as keyof typeof counts] }))}
        value={activeTab}
        onChange={setActiveTab}
      />

      {/* Search + Sort */}
      <div className="mb-5 flex flex-wrap gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search company, DOT, MC, email"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <Button variant="outline" onClick={() => setSortOrder((o) => (o === "newest" ? "oldest" : "newest"))}>
          <ArrowUpDown /> {sortOrder === "newest" ? "Newest first" : "Oldest first"}
        </Button>
      </div>

      {isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState title="No applications found">{search && "Try adjusting your search"}</EmptyState>
      ) : (
        <div className={RULED}>
          {filtered.map((app) => (
            <Link
              key={app.id}
              href={`/admin/requests/${app.id}`}
              className="group flex items-center gap-3 px-3 py-3 sm:gap-4 sm:px-4 hover:bg-secondary focus-visible:-outline-offset-2"
            >
              {app.trailerName && <RowUnit label={app.trailerName} />}
              <div className="min-w-0 flex-1">
                <div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 break-words text-base font-bold">{app.companyName}</span>
                  <Badge variant={STATUS_VARIANT[app.status] ?? "secondary"}>{STATUS_LABELS[app.status] ?? app.status}</Badge>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm">
                  <span><span className="text-muted-foreground">DOT</span> {app.dotNumber}</span>
                  {app.mcNumber && <span><span className="text-muted-foreground">MC</span> {app.mcNumber}</span>}
                  <span className="min-w-0 break-all">{app.email}</span>
                  <span>{app.phone}</span>
                </div>
                {app.trailerName && (
                  <p className="mt-0.5 text-sm font-semibold text-primary">
                    {withoutUnit(app.trailerName)}
                    {app.trailerVin && <span className="font-medium text-muted-foreground">, VIN {app.trailerVin}</span>}
                  </p>
                )}
                <p className="mt-0.5 text-[0.8125rem] text-muted-foreground">
                  Submitted {formatDate(app.createdAt)} · Use: {humanize(app.intendedUse)}
                </p>
              </div>
              <span className="lettering flex shrink-0 items-center gap-1 text-lg text-primary underline-offset-4 group-hover:underline">
                <span className="max-sm:sr-only">Review</span> <ChevronRight className="h-5 w-5" />
              </span>
            </Link>
          ))}
        </div>
      )}
    </AdminPage>
  );
}
