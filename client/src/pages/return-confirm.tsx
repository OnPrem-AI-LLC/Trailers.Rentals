import { useEffect, useState } from "react";
import { useLocation, useParams } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, Clock, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import UnitHeading from "@/components/unit-heading";
import { BackLink, PageTitle, Panel, RateLine } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";

interface ReturnInfo {
  rentalId: string;
  alreadyConfirmed: boolean;
  confirmedAt: string | null;
  trailerVin: string;
  trailerName: string;
  companyName: string;
  startDate: string | null;
  /** The renter said it is back; an admin has not confirmed it yet. */
  reportedAt: string | null;
}

export default function ReturnConfirmPage() {
  const { token } = useParams<{ token: string }>();
  const [, navigate] = useLocation();
  const { user, isLoading: authLoading } = useAuth();
  // Only an admin's tap confirms the return. A renter's tells the yard to come and look.
  const isAdmin = user?.role === "admin";
  const [confirmed, setConfirmed] = useState(false);
  const [reportedAt, setReportedAt] = useState<string | null>(null);
  const [confirmedAt, setConfirmedAt] = useState<string | null>(null);

  const { data, isLoading, isError } = useQuery<ReturnInfo>({
    queryKey: ["/api/return", token],
    queryFn: async () => {
      const res = await fetch(`/api/return/${token}`);
      if (!res.ok) throw new Error("Invalid link");
      return res.json();
    },
    enabled: !!token,
    retry: false,
  });

  useEffect(() => {
    if (data?.alreadyConfirmed) {
      setConfirmed(true);
      setConfirmedAt(data.confirmedAt ?? null);
    }
    setReportedAt(data?.reportedAt ?? null);
  }, [data]);

  const confirmMut = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/return/${token}/confirm`);
      return res.json() as Promise<{ success: boolean; confirmedAt?: string; reportedAt?: string }>;
    },
    onSuccess: (result) => {
      if (result.reportedAt) {
        setReportedAt(result.reportedAt);
      } else {
        setConfirmed(true);
        setConfirmedAt(result.confirmedAt ?? null);
      }
    },
  });

  const trailerLabel = data?.trailerName ?? "Trailer";
  const waiting = !confirmed && !!reportedAt && !isAdmin;

  return (
    <PageShell width="narrow">
      <PageTitle kicker={user && <BackLink href={isAdmin ? `/admin/rentals/${data?.rentalId ?? ""}` : "/dashboard"}>{isAdmin ? "Back to the rental" : "Back to dashboard"}</BackLink>} title={isAdmin ? "Confirm a Return" : "Return Your Trailer"} />

      <Panel>
        {isLoading && (
          <div className="flex flex-col items-center gap-3 py-8">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p>Loading return details…</p>
          </div>
        )}

        {isError && (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <AlertCircle className="h-10 w-10 text-destructive" />
            <h2 className="text-2xl leading-tight">Invalid or expired return link</h2>
            <p>This QR code is no longer valid. Please contact Deluxe Logistics.</p>
          </div>
        )}

        {data && !confirmed && !waiting && (
          <>
            <p className="mb-5 text-[1.0625rem] font-semibold">
              {isAdmin
                ? "Confirm only when the trailer is at the yard. This closes the rental, stops monthly billing now and starts the deposit settlement."
                : "Is the trailer parked at our yard? Let us know and we will check it and confirm the return."}
            </p>
            {isAdmin && reportedAt && <p className="mb-5">The renter reported it back on {new Date(reportedAt).toLocaleString()}.</p>}

            <div className="mb-5 border-y border-brass py-4">
              <UnitHeading label={trailerLabel} />
              <dl className="mt-3">
                <RateLine label="VIN">{data.trailerVin}</RateLine>
                {data.companyName && <RateLine label="Renter">{data.companyName}</RateLine>}
              </dl>
            </div>

            <Button
              variant="rent"
              size="lg"
              className="w-full"
              disabled={confirmMut.isPending || authLoading}
              onClick={() => (user ? confirmMut.mutate() : navigate(loginPath()))}
            >
              {confirmMut.isPending ? (
                <><Loader2 className="animate-spin" /> {isAdmin ? "Confirming…" : "Sending…"}</>
              ) : (
                <>{!user && !authLoading ? "Sign In First" : isAdmin ? "Confirm Return" : "Tell the Yard It Is Back"}</>
              )}
            </Button>

            {confirmMut.isError && (
              <p className="mt-3 text-center font-bold text-destructive">
                {serverMessage(confirmMut.error, "That did not go through. Please try again or contact Deluxe Logistics.")}
              </p>
            )}

            {!isAdmin && (
              <p className="mt-4 text-center text-[0.9375rem] text-muted-foreground">
                Your rental stays open, and monthly billing goes on under your rental agreement, until the yard confirms the return.
              </p>
            )}
          </>
        )}

        {data && waiting && (
          <div className="flex flex-col items-center py-4 text-center">
            <Clock className="mb-4 h-14 w-14 text-warning" />
            <h2 className="mb-2 text-[1.75rem] leading-tight">Waiting for the yard</h2>
            <p>You told us the trailer is back. We check it and confirm the return by email. Your rental stays open until then.</p>
            <p className="mt-2 text-[0.9375rem] text-muted-foreground">Reported {new Date(reportedAt!).toLocaleString()}</p>
            <div className="mt-5 w-full border-t border-brass pt-4 text-left">
              <UnitHeading label={trailerLabel} />
              <dl className="mt-3"><RateLine label="VIN">{data.trailerVin}</RateLine></dl>
            </div>
          </div>
        )}

        {confirmed && (
          <div className="flex flex-col items-center py-4 text-center">
            <CheckCircle2 className="mb-4 h-14 w-14 text-success" />
            <h2 className="mb-2 text-[1.75rem] leading-tight">Return Confirmed!</h2>
            <p>{isAdmin ? "The rental is closed. The deposit is waiting to be settled on the rental page." : "The yard has your trailer back. Thank you for choosing Deluxe Logistics."}</p>
            {confirmedAt && (
              <p className="mt-2 text-[0.9375rem] text-muted-foreground">
                Confirmed at {new Date(confirmedAt).toLocaleString()}
              </p>
            )}
            {data && (
              <div className="mt-5 w-full border-t border-brass pt-4 text-left">
                <UnitHeading label={trailerLabel} />
                <dl className="mt-3"><RateLine label="VIN">{data.trailerVin}</RateLine></dl>
              </div>
            )}
          </div>
        )}
      </Panel>

    </PageShell>
  );
}
