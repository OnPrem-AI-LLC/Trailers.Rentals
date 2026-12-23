import { useEffect } from "react";
import { useLocation, Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { Panel } from "@/components/brand";
import { AdminPage, StatTile } from "@/components/admin/kit";
import { MAIN_SECTIONS, MORE_SECTIONS } from "@/components/admin/admin-header";
import WaitingQueue from "@/components/admin/waiting-queue";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChevronRight, Plus } from "lucide-react";

interface DashboardSummary {
  totalTrailers: number;
  availableTrailers: number;
  rentedTrailers: number;
  pendingApplications: number;
  activeRentals: number;
  mrr: number;
  pendingPickups: number;
  utilizationRate: number;
}

/** One line of the index: a section, a dotted leader, what is in it. */
function IndexLink({ href, label, count }: { href: string; label: string; count?: string }) {
  return (
    <Link href={href} className="group flex min-h-11 items-baseline gap-2 border-b border-border py-2 hover:bg-secondary">
      <span className="lettering text-xl text-heading underline-offset-4 group-hover:underline">{label}</span>
      <span aria-hidden="true" className={`flex-1 ${count ? "border-b-2 border-dotted border-brass" : ""}`} />
      {count ? <span className="text-sm font-bold">{count}</span> : <ChevronRight className="h-4 w-4 self-center text-primary" />}
    </Link>
  );
}

export default function AdminPortal() {
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();

  useEffect(() => {
    if (authLoading) return;
    if (!user) navigate(loginPath());
    else if (user.role !== "admin") navigate("/dashboard");
  }, [user, authLoading, navigate]);

  const { data: summary, isLoading } = useQuery<DashboardSummary>({
    queryKey: ["/api/admin/dashboard"],
    refetchOnMount: "always",
    enabled: !!user && user.role === "admin",
    queryFn: async () => {
      const res = await fetch("/api/admin/dashboard", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load dashboard");
      return res.json();
    },
  });

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  const counts: Record<string, string | undefined> = summary ? {
    "/admin/requests": `${summary.pendingApplications} pending`,
    "/admin/rentals": `${summary.activeRentals} active`,
    "/admin/inventory": `${summary.totalTrailers} total`,
  } : {};

  return (
    <AdminPage
      title="Dashboard"
    >
        <WaitingQueue />

        {/* Stats row */}
        {isLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
            {[1, 2, 3, 4, 5, 6].map(i => <Skeleton key={i} className="h-24" />)}
          </div>
        ) : summary ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
            <StatTile label="Monthly Revenue" value={`$${(summary.mrr / 100).toLocaleString()}`} />
            <StatTile label="Active Rentals" value={summary.activeRentals} />
            <StatTile label="Available Trailers" value={summary.availableTrailers} />
            <StatTile label="Utilization" value={`${summary.utilizationRate}%`} />
            <StatTile label="Pending Apps" value={summary.pendingApplications} highlight={summary.pendingApplications > 0} />
            <StatTile label="Pending Pickups" value={summary.pendingPickups} highlight={summary.pendingPickups > 0} sub="Active, no QR scan yet" />
          </div>
        ) : null}

        <Panel title="Sections" action={<Button asChild size="sm"><Link href="/admin/inventory/new"><Plus /> Add Trailer</Link></Button>}>
          <nav aria-label="Admin sections" className="-mt-2 grid gap-x-10 sm:grid-cols-2 lg:grid-cols-3">
            {[...MAIN_SECTIONS.slice(1), ...MORE_SECTIONS].map((s) => <IndexLink key={s.href} {...s} count={counts[s.href]} />)}
          </nav>
        </Panel>
    </AdminPage>
  );
}
