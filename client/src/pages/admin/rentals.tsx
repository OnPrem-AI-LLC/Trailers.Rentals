import { useEffect, useState } from "react";
import { useLocation, Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { Panel } from "@/components/brand";
import { AdminPage, EmptyState, RentalStatusBadge, RowUnit, StatTile, withoutUnit } from "@/components/admin/kit";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChevronRight, Archive } from "lucide-react";
import { yardClock } from "@shared/constants";
import { reserveState } from "@shared/rental-rules";
import type { Rental } from "@shared/schema";

interface EnrichedRental extends Rental {
  companyName: string;
  companyEmail: string;
  trailerVin: string;
  trailerName: string;
}

export default function AdminRentals() {
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    if (authLoading) return;
    if (!user) navigate(loginPath());
    else if (user.role !== "admin") navigate("/dashboard");
  }, [user, authLoading, navigate]);

  const { data: rentals, isLoading } = useQuery<EnrichedRental[]>({
    queryKey: ["/api/admin/rentals", showArchived ? "archived" : "current"],
    queryFn: async () => {
      const res = await fetch(`/api/admin/rentals${showArchived ? "?archived=only" : ""}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load rentals");
      return res.json() as Promise<EnrichedRental[]>;
    },
    enabled: !!user && user.role === "admin",
    refetchOnMount: "always",
  });

  const active   = rentals?.filter(r => r.status === "active" || r.status === "active_in_use") ?? [];
  const pending  = rentals?.filter(r => r.status === "pending_agreement" || r.status === "pending_payment") ?? [];
  const historic = rentals?.filter(r => r.status === "completed" || r.status === "cancelled") ?? [];

  function RentalRow({ r }: { r: EnrichedRental }) {
    return (
      <Link
        href={`/admin/rentals/${r.id}`}
        className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 py-3 hover:bg-secondary focus-visible:-outline-offset-2 sm:flex-nowrap"
      >
        <RowUnit label={r.trailerName} />
        <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-6rem)]">
          <p className="font-bold">
            {r.companyName} <span className="ml-1 text-[0.8125rem] font-medium text-muted-foreground">#{r.id.slice(-8).toUpperCase()}</span>
          </p>
          <p className="mt-0.5 break-words text-sm text-muted-foreground">{withoutUnit(r.trailerName)}, VIN {r.trailerVin}</p>
        </div>
        <div className="shrink-0 max-sm:basis-[calc(100%-13rem)] sm:text-right">
          <p className="font-bold">${(r.monthlyRate / 100).toLocaleString()}<span className="text-sm font-medium text-muted-foreground">/mo</span></p>
          <p className={`text-[0.8125rem] font-semibold ${r.paymentOverdueSince ? "text-destructive" : r.depositPaid ? "text-success" : "text-muted-foreground"}`}>
            {r.paymentOverdueSince ? "Payment overdue" : r.depositPaid ? "First payment paid" : reserveState(r) === "held" ? `Reserved until ${yardClock(r.reservedUntil!)}` : "Not paid"}
          </p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2 sm:ml-0 sm:w-48 sm:justify-end">
          <RentalStatusBadge rental={r} />
          <ChevronRight className="h-4 w-4 text-primary" />
        </div>
      </Link>
    );
  }

  function Section({ title, items }: { title: string; items: EnrichedRental[] }) {
    if (!items.length) return null;
    return (
      <Panel title={title} action={<span className="lettering text-xl">{items.length}</span>} className="mb-6 pb-2 sm:p-5 sm:pb-2">
        <div className="-mt-4 divide-y divide-border">
          {items.map(r => <RentalRow key={r.id} r={r} />)}
        </div>
      </Panel>
    );
  }

  return (
    <AdminPage
      title="Rentals & Agreements"
      lead={showArchived ? "Archived rentals, hidden from the main list" : "All active contracts, payment status, and history"}
      actions={
        <Button variant="outline" size="sm" onClick={() => setShowArchived((v) => !v)}>
          <Archive /> {showArchived ? "Show Current" : "Show Archived"}
        </Button>
      }
    >
      {!isLoading && rentals && !showArchived && (
        <div className="mb-6 grid grid-cols-3 gap-2 sm:gap-3">
          <StatTile label="Active" value={active.length} />
          <StatTile label="Awaiting Action" value={pending.length} highlight={pending.length > 0} />
          <StatTile label="Closed" value={historic.length} />
        </div>
      )}

      {isLoading ? (
        <div className="space-y-2">
          {[1,2,3].map(i => <Skeleton key={i} className="h-20" />)}
        </div>
      ) : !rentals || rentals.length === 0 ? (
        <EmptyState title={showArchived ? "No archived rentals" : "No rentals yet"}>
          {!showArchived && "Approve applications to create rental contracts."}
        </EmptyState>
      ) : (
        <>
          <Section title="Active Rentals" items={active} />
          <Section title="Awaiting Action" items={pending} />
          <Section title="Closed Rentals" items={historic} />
        </>
      )}
    </AdminPage>
  );
}
