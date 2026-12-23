import { useEffect, useState } from "react";
import { useLocation, useParams } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import UnitHeading from "@/components/unit-heading";
import { PageTitle, Panel, RateLine } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";

interface ReturnInfo {
  rentalId: string;
  alreadyConfirmed: boolean;
  confirmedAt: string | null;
  trailerVin: string;
  trailerName: string;
  companyName: string;
  startDate: string | null;
}

export default function ReturnConfirmPage() {
  const { token } = useParams<{ token: string }>();
  const [, navigate] = useLocation();
  const { user, isLoading: authLoading } = useAuth();
  const [confirmed, setConfirmed] = useState(false);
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
  }, [data]);

  const confirmMut = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/return/${token}/confirm`);
      return res.json() as Promise<{ success: boolean; confirmedAt: string }>;
    },
    onSuccess: (result) => {
      setConfirmed(true);
      setConfirmedAt(result.confirmedAt);
    },
  });

  const trailerLabel = data?.trailerName ?? "Trailer";

  return (
    <PageShell width="narrow" footer={false}>
      <PageTitle title="Trailer Return Confirmation" />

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

        {data && !confirmed && (
          <>
            <p className="lettering mb-2 text-xl text-muted-foreground">Return check-in</p>
            <h2 className="mb-2 text-2xl leading-tight">Returning the trailer?</h2>
            <p className="mb-5">Confirm you have returned the trailer to Deluxe Logistics.</p>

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
                <><Loader2 className="animate-spin" /> Confirming Return…</>
              ) : (
                <>{user || authLoading ? "Confirm Return" : "Sign In to Confirm"}</>
              )}
            </Button>

            {confirmMut.isError && (
              <p className="mt-3 text-center font-bold text-destructive">
                {serverMessage(confirmMut.error, "Failed to confirm. Please try again or contact Deluxe Logistics.")}
              </p>
            )}

            <p className="mt-4 text-center text-[0.9375rem] text-muted-foreground">
              By tapping "Confirm Return" you acknowledge returning this trailer to Deluxe Logistics.
            </p>
          </>
        )}

        {confirmed && (
          <div className="flex flex-col items-center py-4 text-center">
            <CheckCircle2 className="mb-4 h-14 w-14 text-success" />
            <h2 className="mb-2 text-[1.75rem] leading-tight">Return Confirmed!</h2>
            <p>Your return has been recorded. Thank you for choosing Deluxe Logistics.</p>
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

      <p className="mt-6 text-center text-sm text-muted-foreground">
        © {new Date().getFullYear()} Deluxe Logistics Inc. · No Mileage Fees · No BS Fees
      </p>
    </PageShell>
  );
}
