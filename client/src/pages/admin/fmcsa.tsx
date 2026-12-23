import { useEffect, useState } from "react";
import { useLocation, Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { Notice, Panel } from "@/components/brand";
import { AdminPage, CAPTION } from "@/components/admin/kit";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Search } from "lucide-react";

interface SaferResult {
  success: boolean;
  error?: string;
  data?: {
    dotNumber?: string;
    legalName?: string;
    dbaName?: string;
    carrierOperation?: string;
    entityType?: string;
    operatingStatus?: string;
    mcNumber?: string;
    totalPowerUnits?: number;
    totalDrivers?: number;
    safetyRating?: string;
    safetyRatingDate?: string;
    mcs150Date?: string;
    physicalAddress?: string;
    phoneNumber?: string;
    crashTotal?: number;
    fatalCrash?: number;
    injCrash?: number;
    towCrash?: number;
    inspTotal?: number;
    inspDriverOos?: number;
    inspVehicleOos?: number;
  };
}

function StatusBadge({ status }: { status?: string }) {
  if (!status) return null;
  const s = status.toUpperCase();
  if (s === "AUTHORIZED FOR HM INSURANCE" || s.includes("ACTIVE") || s === "AUTHORIZED FOR PROPERTY") {
    return <Badge variant="success" className="whitespace-normal">{status}</Badge>;
  }
  if (s.includes("NOT") || s.includes("INACTIVE") || s.includes("REVOKED")) {
    return <Badge variant="destructive" className="whitespace-normal">{status}</Badge>;
  }
  return <Badge variant="warning" className="whitespace-normal">{status}</Badge>;
}

export default function AdminFMCSAPage() {
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const [dot, setDot] = useState("");
  const [mc, setMc] = useState("");
  const [queryParams, setQueryParams] = useState<{ dot?: string; mc?: string } | null>(null);

  useEffect(() => {
    if (!authLoading && !user) navigate(loginPath());
  }, [user, authLoading, navigate]);

  const { data: result, isLoading, isFetching, isError } = useQuery<SaferResult>({
    queryKey: ["/api/admin/fmcsa", queryParams],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (queryParams?.dot) params.set("dot", queryParams.dot);
      if (queryParams?.mc) params.set("mc", queryParams.mc);
      const res = await fetch(`/api/admin/fmcsa?${params.toString()}`, { credentials: "include" });
      if (!res.ok) throw new Error("Lookup failed");
      return res.json();
    },
    enabled: !!queryParams && !!user,
    retry: false,
  });

  if (authLoading || !user) return null;
  if (user.role !== "admin") { navigate("/dashboard"); return null; }

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!dot.trim() && !mc.trim()) return;
    setQueryParams({ dot: dot.trim() || undefined, mc: mc.trim() || undefined });
  }

  const d = result?.data;

  return (
    <AdminPage title="FMCSA SAFER Carrier Lookup" width="medium">
      {/* Search form */}
      <form onSubmit={handleSearch} className="mb-6">
        <Panel>
          <p className="mb-4 text-[0.9375rem]">
            Look up any carrier in the FMCSA SAFER database by DOT number or MC number.
            Leave one blank to search by only one identifier.
          </p>
          <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="fmcsa-dot" className="mb-1.5 block">DOT Number</Label>
              <Input
                id="fmcsa-dot"
                placeholder="e.g. 1234567"
                value={dot}
                onChange={(e) => setDot(e.target.value.replace(/\D/g, ""))}
              />
            </div>
            <div>
              <Label htmlFor="fmcsa-mc" className="mb-1.5 block">MC Number</Label>
              <Input
                id="fmcsa-mc"
                placeholder="e.g. 987654"
                value={mc}
                onChange={(e) => setMc(e.target.value.replace(/\D/g, ""))}
              />
            </div>
          </div>
          <Button type="submit" disabled={isLoading || isFetching || (!dot.trim() && !mc.trim())}>
            <Search /> {isLoading || isFetching ? "Looking up…" : "Look Up Carrier"}
          </Button>
        </Panel>
      </form>

      {/* Results */}
      {isError && (
        <Notice tone="danger">Lookup failed. The FMCSA API may be unavailable or the carrier was not found.</Notice>
      )}

      {result && !result.success && !isLoading && (
        <Notice tone="warning">No carrier found. Check the DOT or MC number and try again.</Notice>
      )}

      {result?.success && d && (
        <Panel title={d.legalName ?? "Unknown Carrier"} action={<StatusBadge status={d.operatingStatus} />}>
          {d.dbaName && d.dbaName !== d.legalName && (
            <p className="mb-3 text-sm text-muted-foreground">DBA: {d.dbaName}</p>
          )}

          {/* Identity grid */}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
            {[
              { label: "DOT Number", value: d.dotNumber },
              { label: "MC Number", value: d.mcNumber || "N/A" },
              { label: "Entity Type", value: d.entityType },
              { label: "Carrier Operation", value: d.carrierOperation },
              { label: "Safety Rating", value: d.safetyRating || "Not Rated" },
              { label: "Safety Rating Date", value: d.safetyRatingDate ? new Date(d.safetyRatingDate).toLocaleDateString() : "N/A" },
              { label: "Power Units", value: d.totalPowerUnits?.toString() ?? "N/A" },
              { label: "Drivers", value: d.totalDrivers?.toString() ?? "N/A" },
              { label: "MCS-150 Date", value: d.mcs150Date ? new Date(d.mcs150Date).toLocaleDateString() : "N/A" },
            ].filter(row => row.value).map(row => (
              <div key={row.label} className="min-w-0 border-b border-border pb-2">
                <dt className={CAPTION}>{row.label}</dt>
                <dd className="break-words font-bold">{row.value}</dd>
              </div>
            ))}
          </dl>

          {/* Contact */}
          {(d.physicalAddress || d.phoneNumber) && (
            <div className="mt-5">
              <h3 className="lettering mb-1.5 text-xl">Contact</h3>
              {d.physicalAddress && <p className="text-[0.9375rem]">{d.physicalAddress}</p>}
              {d.phoneNumber && <p className="text-[0.9375rem]">{d.phoneNumber}</p>}
            </div>
          )}

          {/* Safety stats */}
          {(d.crashTotal != null || d.inspTotal != null) && (
            <div className="mt-5">
              <h3 className="lettering mb-2 text-xl">Safety Stats</h3>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { label: "Total Crashes", value: d.crashTotal, warn: (d.crashTotal ?? 0) > 5 },
                  { label: "Fatal Crashes", value: d.fatalCrash, warn: (d.fatalCrash ?? 0) > 0 },
                  { label: "Injury Crashes", value: d.injCrash, warn: false },
                  { label: "Tow Crashes", value: d.towCrash, warn: false },
                  { label: "Total Inspections", value: d.inspTotal, warn: false },
                  { label: "Driver OOS", value: d.inspDriverOos, warn: (d.inspDriverOos ?? 0) > 0 },
                  { label: "Vehicle OOS", value: d.inspVehicleOos, warn: (d.inspVehicleOos ?? 0) > 0 },
                ].filter(s => s.value != null).map(s => (
                  <div key={s.label} className={`border p-2.5 ${s.warn ? "border-destructive bg-danger-soft" : "border-border bg-background"}`}>
                    <dt className={CAPTION}>{s.label}</dt>
                    <dd className={`text-lg font-bold ${s.warn ? "text-destructive" : ""}`}>{s.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </Panel>
      )}
    </AdminPage>
  );
}
