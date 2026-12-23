import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useParams, useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { AlertCircle, Camera, CheckCircle2, ChevronLeft, ChevronRight, Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import UnitHeading from "@/components/unit-heading";
import { PageTitle, Panel, RateLine } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";

interface PhotoItem {
  id: string;
  url: string;
  label: string | null;
}

interface PickupInfo {
  rentalId: string;
  alreadyConfirmed: boolean;
  confirmedAt: string | null;
  trailerVin: string;
  trailerName: string;
  companyName: string;
  startDate: string | null;
  requiresLogin: boolean;
  isAuthorized: boolean;
  existingPhotos: PhotoItem[];
}

const STEP_LABELS = ["Confirm Trailer", "Pre-Inspection Photos", "Complete Check-in"];

/** The unit being picked up: name, stencilled number, VIN and any other lines. */
function TrailerDetails({ label, vin, children }: { label: string; vin: string; children?: ReactNode }) {
  return (
    <div className="mb-5 w-full border-y border-brass py-4 text-left">
      <UnitHeading label={label} />
      <dl className="mt-3">
        <RateLine label="VIN">{vin}</RateLine>
        {children}
      </dl>
    </div>
  );
}

function StepHead({ step, title, children }: { step: string; title: string; children: ReactNode }) {
  return (
    <div className="mb-5">
      <p className="lettering mb-2 text-xl text-muted-foreground">{step}</p>
      <h2 className="mb-2 text-2xl leading-tight">{title}</h2>
      <p>{children}</p>
    </div>
  );
}

const photoTile =
  "flex aspect-square cursor-pointer flex-col items-center justify-center gap-2 border-2 border-dashed border-maroon bg-background text-primary hover:bg-accent focus-within:outline focus-within:outline-[3px] focus-within:outline-offset-2 focus-within:outline-ring";

export default function PickupConfirmPage() {
  const { token } = useParams<{ token: string }>();
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const [step, setStep] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const [confirmedAt, setConfirmedAt] = useState<string | null>(null);
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [uploading, setUploading] = useState(false);

  const { data, isLoading, isError, refetch } = useQuery<PickupInfo>({
    queryKey: ["/api/pickup", token, user?.id ?? "anon"],
    queryFn: async () => {
      const res = await fetch(`/api/pickup/${token}`);
      if (!res.ok) throw new Error("Invalid link");
      return res.json();
    },
    enabled: !!token,
    retry: false,
    staleTime: 0,
  });

  useEffect(() => {
    if (data?.alreadyConfirmed) {
      setConfirmed(true);
      setConfirmedAt(data.confirmedAt ?? null);
    }
    if (data?.existingPhotos) {
      setPhotos(data.existingPhotos);
    }
  }, [data]);

  const uploadPhoto = async (file: File, label?: string) => {
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("photo", file);
      if (label) formData.append("label", label);
      const res = await fetch(`/api/pickup/${token}/photos`, {
        method: "POST",
        body: formData,
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Upload failed");
      }
      const photo = await res.json() as PhotoItem;
      setPhotos(prev => [...prev, photo]);
    } finally {
      setUploading(false);
    }
  };

  const confirmMut = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/pickup/${token}/confirm`);
      return res.json() as Promise<{ success: boolean; confirmedAt: string }>;
    },
    onSuccess: (result) => {
      setConfirmed(true);
      setConfirmedAt(result.confirmedAt);
    },
  });

  const trailerLabel = data?.trailerName ?? "Trailer";

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    Array.from(files).forEach(file => {
      if (file.size > 10 * 1024 * 1024) return;
      uploadPhoto(file);
    });
    e.target.value = "";
  };

  const handleLoginRedirect = () => {
    navigate(loginPath());
  };

  return (
    <PageShell width="narrow" footer={false}>
      <PageTitle title="Trailer Check-in" />

      <Panel>
        {isLoading && (
          <div className="flex flex-col items-center gap-3 py-8">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p>Loading check-in details…</p>
          </div>
        )}

        {isError && (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <AlertCircle className="h-10 w-10 text-destructive" />
            <h2 className="text-2xl leading-tight">Invalid or expired pickup link</h2>
            <p>This QR code is no longer valid. Please contact Deluxe Logistics.</p>
          </div>
        )}

        {data && data.requiresLogin && !confirmed && (
          <>
            <h2 className="mb-2 text-2xl leading-tight">Sign In Required</h2>
            <p className="mb-5">
              Please sign in to your renter account to complete the check-in for this trailer.
            </p>
            <TrailerDetails label={trailerLabel} vin={data.trailerVin} />
            <Button variant="rent" size="lg" className="w-full" onClick={handleLoginRedirect}>
              Sign In to Check In
            </Button>
          </>
        )}

        {data && !data.requiresLogin && !data.isAuthorized && !confirmed && (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <AlertCircle className="h-10 w-10 text-destructive" />
            <h2 className="text-2xl leading-tight">Not Authorized</h2>
            <p>
              Your account is not associated with this rental. Please sign in with the correct renter account.
            </p>
            <Button onClick={handleLoginRedirect} className="mt-2">
              Switch Account
            </Button>
          </div>
        )}

        {data && !data.requiresLogin && data.isAuthorized && !confirmed && (
          <>
            {/* Step indicator */}
            <ol className="mb-6 flex gap-1.5">
              {STEP_LABELS.map((label, i) => (
                <li key={i} aria-current={i === step ? "step" : undefined} className="min-w-0 flex-1">
                  <div className={`h-3 border border-maroon ${i < step ? "bg-maroon" : i === step ? "bg-gold" : ""}`} />
                  <span className={`mt-1.5 block text-center text-[0.8125rem] leading-tight ${i <= step ? "font-bold text-heading" : "text-muted-foreground"}`}>
                    {label}
                  </span>
                </li>
              ))}
            </ol>

            {/* Step 0: Confirm trailer details */}
            {step === 0 && (
              <>
                <StepHead step="Step 1 of 3" title="Confirm Trailer Details">
                  Verify the trailer information below matches the unit you are picking up.
                </StepHead>

                <TrailerDetails label={trailerLabel} vin={data.trailerVin}>
                  {data.companyName && <RateLine label="Renter">{data.companyName}</RateLine>}
                  {data.startDate && <RateLine label="Rental Start">{new Date(data.startDate).toLocaleDateString()}</RateLine>}
                </TrailerDetails>

                <Button variant="rent" size="lg" className="w-full" onClick={() => setStep(1)}>
                  Confirm &amp; Continue <ChevronRight />
                </Button>
              </>
            )}

            {/* Step 1: Pre-inspection photos */}
            {step === 1 && (
              <>
                <StepHead step="Step 2 of 3" title="Pre-Inspection Photos">
                  Take or upload at least <strong>2 photos</strong> of the trailer exterior for the pre-inspection record.
                </StepHead>

                {/* Photo grid */}
                <div className="mb-4 grid grid-cols-2 gap-3">
                  {photos.map((photo) => (
                    <div key={photo.id} className="relative aspect-square overflow-hidden border-4 border-maroon bg-secondary">
                      <img src={photo.url} alt={photo.label || "Inspection photo"} className="h-full w-full object-cover" />
                      {photo.label && (
                        <div className="lettering absolute inset-x-0 bottom-0 bg-maroon px-2 py-1.5 text-lg leading-none text-cream">
                          {photo.label}
                        </div>
                      )}
                    </div>
                  ))}

                  {/* Upload placeholder */}
                  <label className={photoTile}>
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="sr-only"
                      onChange={handleFileSelect}
                      disabled={uploading}
                    />
                    {uploading ? (
                      <Loader2 className="h-7 w-7 animate-spin" />
                    ) : (
                      <>
                        <Camera className="h-7 w-7" />
                        <span className="lettering text-xl">Take Photo</span>
                      </>
                    )}
                  </label>

                  {/* Upload from gallery */}
                  <label className={photoTile}>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      className="sr-only"
                      onChange={handleFileSelect}
                      disabled={uploading}
                    />
                    {uploading ? (
                      <Loader2 className="h-7 w-7 animate-spin" />
                    ) : (
                      <>
                        <Upload className="h-7 w-7" />
                        <span className="lettering text-xl">Upload</span>
                      </>
                    )}
                  </label>
                </div>

                <p className={`mb-4 flex items-center gap-2 font-bold ${photos.length >= 2 ? "text-success" : "text-warning"}`}>
                  {photos.length} of 2 minimum photos uploaded
                  {photos.length >= 2 && <CheckCircle2 className="h-5 w-5" />}
                </p>

                <div className="flex gap-3">
                  <Button variant="outline" size="lg" onClick={() => setStep(0)} className="px-4">
                    <ChevronLeft /> Back
                  </Button>
                  <Button
                    variant="rent"
                    size="lg"
                    className="flex-1"
                    disabled={photos.length < 2 || uploading}
                    onClick={() => setStep(2)}
                  >
                    Continue <ChevronRight />
                  </Button>
                </div>

                {photos.length < 2 && (
                  <p className="mt-3 text-center text-[0.9375rem] text-muted-foreground">
                    You need at least 2 photos to proceed.
                  </p>
                )}
              </>
            )}

            {/* Step 2: Final confirmation */}
            {step === 2 && (
              <>
                <StepHead step="Step 3 of 3" title="Complete Check-in">
                  Review your details and photos, then confirm pickup.
                </StepHead>

                <TrailerDetails label={trailerLabel} vin={data.trailerVin}>
                  <RateLine label="Photos">{photos.length} uploaded</RateLine>
                </TrailerDetails>

                {/* Photo thumbnails */}
                <div className="mb-5 flex gap-2 overflow-x-auto pb-1">
                  {photos.map((photo) => (
                    <img
                      key={photo.id}
                      src={photo.url}
                      alt="Pre-inspection"
                      className="h-20 w-20 shrink-0 border-2 border-maroon object-cover"
                    />
                  ))}
                </div>

                <div className="flex gap-3">
                  <Button variant="outline" size="lg" onClick={() => setStep(1)} className="px-4">
                    <ChevronLeft /> Back
                  </Button>
                  <Button
                    variant="rent"
                    size="lg"
                    className="flex-1 px-4"
                    disabled={confirmMut.isPending}
                    onClick={() => confirmMut.mutate()}
                  >
                    {confirmMut.isPending ? (
                      <><Loader2 className="animate-spin" /> Confirming…</>
                    ) : (
                      <>Confirm Pickup</>
                    )}
                  </Button>
                </div>

                {confirmMut.isError && (
                  <p className="mt-3 text-center font-bold text-destructive">
                    {serverMessage(confirmMut.error, "Failed to confirm. Please try again.")}
                  </p>
                )}

                <p className="mt-4 text-center text-[0.9375rem] text-muted-foreground">
                  By tapping "Confirm Pickup" you acknowledge physical receipt of this trailer and that the pre-inspection photos are accurate.
                </p>
              </>
            )}
          </>
        )}

        {confirmed && (
          <div className="flex flex-col items-center py-4 text-center">
            <CheckCircle2 className="mb-4 h-14 w-14 text-success" />
            <h2 className="mb-2 text-[1.75rem] leading-tight">Check-in Complete!</h2>
            <p>
              Your pickup has been recorded with {photos.length || "your"} pre-inspection photos. Deluxe Logistics has been notified.
            </p>
            {confirmedAt && (
              <p className="mt-2 text-[0.9375rem] text-muted-foreground">
                Confirmed at {new Date(confirmedAt).toLocaleString()}
              </p>
            )}
            {data && <div className="mt-5 w-full"><TrailerDetails label={trailerLabel} vin={data.trailerVin} /></div>}
            {user && <Button onClick={() => navigate("/dashboard")}>Go to Dashboard</Button>}
          </div>
        )}
      </Panel>

      <p className="mt-6 text-center text-sm text-muted-foreground">
        © {new Date().getFullYear()} Deluxe Logistics Inc. · No Mileage Fees · No BS Fees
      </p>
    </PageShell>
  );
}
