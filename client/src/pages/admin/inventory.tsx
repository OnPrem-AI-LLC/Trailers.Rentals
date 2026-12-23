import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { AdminPage, EmptyState, FilterRow, RULED, StatTile, SUCCESS_OUTLINE, type StatusVariant } from "@/components/admin/kit";
import { UnitTag } from "@/components/brand";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest, serverMessage } from "@/lib/queryClient";
import { formatTypeLabel, formatTrailerName } from "@shared/trailer-format";
import { compareNewestFirst } from "@shared/trailer-format";
import { Plus, Pencil, QrCode, RotateCcw } from "lucide-react";
import { holdReason, isListable, isLive } from "@shared/rental-rules";
import type { TrailerWithPhotos } from "@shared/schema";

/** `heldBy`: the open rental that keeps the unit off the site. */
type AdminTrailer = TrailerWithPhotos & { heldBy: { id: string; status: string; companyName: string } | null };

function formatPrice(cents: number) {
  return `$${(cents / 100).toLocaleString()}`;
}

const STATUS_VARIANT: Record<string, StatusVariant> = {
  available: "success",
  rented: "warning",
  maintenance: "info",
  inactive: "secondary",
};

export default function AdminInventory() {
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [filter, setFilter] = useState<string>("all");

  const { data: trailers = [], isLoading } = useQuery<AdminTrailer[]>({
    queryKey: ["/api/admin/trailers"],
    queryFn: async () => {
      const res = await fetch("/api/admin/trailers", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load trailers");
      return res.json();
    },
    enabled: !!user && user.role === "admin",
  });

  const retireMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/admin/trailers/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/trailers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/trailers"] });
      toast({ title: "Trailer retired", description: "Status set to inactive." });
    },
    onError: () => toast({ title: "Error", description: "Could not retire trailer.", variant: "destructive" }),
  });

  const restoreMutation = useMutation({
    mutationFn: (id: string) => apiRequest("POST", `/api/admin/trailers/${id}/restore`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/trailers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/trailers"] });
      toast({ title: "Trailer restored", description: "Status set to available." });
    },
    onError: (err) => toast({ title: "Error", description: serverMessage(err, "Could not restore trailer."), variant: "destructive" }),
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      apiRequest("PATCH", `/api/admin/trailers/${id}`, { status }),
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/trailers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/trailers"] });
      toast(
        vars.status === "available"
          ? { title: "Published to site", description: "The unit is listed as available to rent." }
          : { title: "Hidden from site", description: "The unit is in service and no longer listed." },
      );
    },
    onError: (err) => toast({ title: "Error", description: serverMessage(err, "Could not update status."), variant: "destructive" }),
  });

  const downloadQR = (id: string, vin: string) => {
    const a = document.createElement("a");
    a.href = `/api/admin/trailers/${id}/qr`;
    a.download = `trailer-${vin}-qr.png`;
    a.click();
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  if (!user || user.role !== "admin") {
    navigate(loginPath());
    return null;
  }

  const FILTER_OPTS = [
    { label: "All", value: "all" },
    { label: "Available", value: "available" },
    { label: "Rented", value: "rented" },
    { label: "Maintenance", value: "maintenance" },
    { label: "Inactive", value: "inactive" },
  ];

  // Same order as the public site: newest model year first, no-year units last.
  const filtered = (filter === "all" ? trailers : trailers.filter((t) => t.status === filter))
    .slice()
    .sort(compareNewestFirst);

  const counts = {
    total: trailers.filter(t => t.status !== "inactive").length,
    available: trailers.filter(t => isListable(t, t.heldBy)).length,
    held: trailers.filter(t => t.status === "available" && t.heldBy).length,
    rented: trailers.filter(t => t.status === "rented").length,
    inactive: trailers.filter(t => t.status === "inactive").length,
  };

  return (
    <AdminPage
      title="Trailer Inventory"
      actions={<Button asChild><Link href="/admin/inventory/new"><Plus /> Add Trailer</Link></Button>}
      lead={
        <>
          {counts.total} active units · {counts.available} available · {counts.held > 0 ? `${counts.held} held · ` : ""}{counts.rented} rented
          <span className="mt-1 block text-sm text-muted-foreground">
            Only units marked <strong className="text-success">available</strong> appear on the public site.
            A unit is held, and not listed, from the moment a rental is created for it until that rental is closed or deleted.
            Rented and in-service units are hidden automatically; use Hide / Publish to switch a unit.
          </span>
        </>
      }
    >
      <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        <StatTile label="Active" value={counts.total} />
        <StatTile label="Available" value={counts.available} />
        <StatTile label="Rented" value={counts.rented} />
        <StatTile label="Inactive" value={counts.inactive} />
      </div>

      <FilterRow
        label="Filter by status"
        options={FILTER_OPTS.map((opt) => ({
          ...opt,
          count: opt.value === "all" ? trailers.length : trailers.filter(t => t.status === opt.value).length,
        }))}
        value={filter}
        onChange={setFilter}
      />

      {isLoading ? (
        <div className="space-y-2">
          {[1, 2, 3].map(i => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState title="No trailers found">
          <Button asChild variant="outline" size="sm" className="mt-3"><Link href="/admin/inventory/new"><Plus /> Add your first trailer</Link></Button>
        </EmptyState>
      ) : (
        <div className={RULED}>
          {filtered.map((trailer) => {
            const primary = trailer.photos.find(p => p.isPrimary) ?? trailer.photos[0];
            return (
              <div
                key={trailer.id}
                className={`flex flex-wrap items-start gap-x-3 gap-y-2.5 px-3 py-3 sm:items-center sm:gap-x-4 sm:px-4 ${trailer.status === "inactive" ? "bg-secondary" : ""}`}
              >
                <UnitTag unit={trailer.unitNumber} className="min-w-[72px] self-start text-2xl sm:self-center" />
                {/* Thumbnail */}
                <div className="hidden h-16 w-20 shrink-0 sm:block border-2 border-maroon bg-secondary">
                  {primary ? (
                    <img src={primary.url} alt="trailer" className="h-full w-full object-cover" />
                  ) : (
                    <span className="grid h-full place-items-center text-xs text-muted-foreground">No photo</span>
                  )}
                </div>

                {/* Info */}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 basis-full font-label text-2xl leading-none tracking-[0.02em] text-heading sm:basis-auto">{formatTrailerName(trailer)}</span>
                    {trailer.status === "available" && trailer.heldBy
                      ? <Badge variant="warning">held</Badge>
                      : <Badge variant={STATUS_VARIANT[trailer.status] ?? "info"}>{trailer.status}</Badge>}
                    <Badge variant="outline">{formatTypeLabel(trailer.type)}</Badge>
                  </div>
                  <p className="mt-1 break-all text-[0.8125rem] text-muted-foreground">VIN: {trailer.vin}</p>
                  <p className="mt-0.5 text-sm">
                    {formatPrice(trailer.priceMonthly)}/mo
                    {trailer.engineHourRate ? ` · +${formatPrice(trailer.engineHourRate)}/hr` : ""}
                    {" · "}{trailer.photos.length} photo{trailer.photos.length !== 1 ? "s" : ""}
                    {trailer.status !== "inactive" && (
                      <> · {isListable(trailer, trailer.heldBy)
                        ? <span className="whitespace-nowrap font-semibold text-success">Listed</span>
                        : <span className="whitespace-nowrap text-muted-foreground">Hidden</span>}</>
                    )}
                  </p>
                  {trailer.heldBy && (
                    <p className="mt-0.5 text-sm">
                      <Link href={`/admin/rentals/${trailer.heldBy.id}`} className="font-semibold text-primary underline underline-offset-4 hover:decoration-2">
                        {isLive(trailer.heldBy) ? "On" : "Held for"} {holdReason(trailer.heldBy)}
                      </Link>{" "}
                      ({trailer.heldBy.companyName})
                    </p>
                  )}
                </div>

                {/* Actions */}
                <div className="grid w-full auto-cols-fr grid-flow-col gap-2 sm:flex sm:w-auto sm:items-center lg:justify-end">
                  <Button asChild variant="outline" size="sm"><Link href={`/admin/inventory/${trailer.id}`}><Pencil /> Edit</Link></Button>
                  <Button variant="outline" size="sm" onClick={() => downloadQR(trailer.id, trailer.vin ?? trailer.id)}>
                    <QrCode /> QR
                  </Button>

                  {trailer.status === "available" && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={statusMutation.isPending}
                      onClick={() => statusMutation.mutate({ id: trailer.id, status: "maintenance" })}
                    >
                      Hide
                    </Button>
                  )}
                  {trailer.status === "maintenance" && (
                    <Button
                      variant="outline"
                      size="sm"
                      className={SUCCESS_OUTLINE}
                      disabled={statusMutation.isPending}
                      onClick={() => statusMutation.mutate({ id: trailer.id, status: "available" })}
                    >
                      Publish
                    </Button>
                  )}

                  {trailer.status === "inactive" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className={SUCCESS_OUTLINE}
                      disabled={restoreMutation.isPending}
                      onClick={() => restoreMutation.mutate(trailer.id)}
                    >
                      <RotateCcw /> Restore
                    </Button>
                  ) : trailer.status !== "rented" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="px-2 underline underline-offset-4"
                      disabled={retireMutation.isPending}
                      onClick={() => {
                        if (confirm(`Retire trailer ${trailer.vin}? It will be hidden from public inventory.`)) {
                          retireMutation.mutate(trailer.id);
                        }
                      }}
                    >
                      Retire
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </AdminPage>
  );
}
