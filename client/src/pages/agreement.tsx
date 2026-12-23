import { useRef, useState, useEffect, useCallback } from "react";
import type { ReactNode } from "react";
import { useParams, useLocation } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import { CheckCircle, FileText, Loader2, AlertTriangle, PenLine, Type, Trash2, AlertCircle } from "lucide-react";
import type { Rental, Company } from "@shared/schema";
import { agreementClauses } from "@shared/agreement";
import { COMPANY, YARD } from "@shared/constants";
import { RESERVE_RULE, SERVICE_PLAN, refundRule, firstPaymentBreakdown, formatCents, monthlyTotalCents, servicePlanCents, servicePlanSummary } from "@shared/pricing";
import { formatTypeLabel, formatUnitLabel } from "@shared/trailer-format";
import { canBeSigned, hasPendingPrice, isClosed, needsNewSignature, termsToSign } from "@shared/rental-rules";
import FirstPaymentLines from "@/components/first-payment-lines";
import SignedAgreement from "@/components/signed-agreement";
import UnitHeading from "@/components/unit-heading";
import { BackLink, PageTitle, Panel, PinstripeRule } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";

interface TrailerInfo {
  id: string;
  vin: string;
  type: string;
  make: string | null;
  model: string | null;
  year: string | null;
  unitNumber: string | null;
  priceMonthly: number;
  engineHourRate?: number | null;
  description: string | null;
}

interface AgreementData {
  rental: Rental;
  trailer: TrailerInfo | null;
  company: Company | null;
}

type SignMode = "draw" | "type";

// ── Canvas Signature Pad ─────────────────────────────────────────────────────
// The saved image keeps its white ink: the signed agreement the server writes
// sets it on a dark box (.sig-img in server/agreement-document.ts). Only the pad on screen
// is inverted, so it reads as dark ink on paper.
function SignatureCanvas({ onChange }: { onChange: (dataUrl: string | null) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  const [hasContent, setHasContent] = useState(false);

  function getPos(e: MouseEvent | TouchEvent, canvas: HTMLCanvasElement) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    if ("touches" in e && e.touches.length > 0) {
      const t = e.touches[0];
      return { x: (t.clientX - rect.left) * scaleX, y: (t.clientY - rect.top) * scaleY };
    }
    const me = e as MouseEvent;
    return { x: (me.clientX - rect.left) * scaleX, y: (me.clientY - rect.top) * scaleY };
  }

  function startDraw(e: React.MouseEvent | React.TouchEvent) {
    e.preventDefault();
    drawing.current = true;
    lastPoint.current = getPos(e.nativeEvent, canvasRef.current!);
  }

  function draw(e: React.MouseEvent | React.TouchEvent) {
    if (!drawing.current) return;
    e.preventDefault();
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const pos = getPos(e.nativeEvent, canvas);
    ctx.beginPath();
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#ffffff";
    if (lastPoint.current) {
      ctx.moveTo(lastPoint.current.x, lastPoint.current.y);
      ctx.lineTo(pos.x, pos.y);
    }
    ctx.stroke();
    lastPoint.current = pos;
    setHasContent(true);
    onChange(canvas.toDataURL("image/png"));
  }

  function endDraw() {
    drawing.current = false;
    lastPoint.current = null;
  }

  function clear() {
    const canvas = canvasRef.current!;
    canvas.getContext("2d")!.clearRect(0, 0, canvas.width, canvas.height);
    setHasContent(false);
    onChange(null);
  }

  return (
    <div className="relative border-2 border-dashed border-maroon bg-background">
      <canvas
        ref={canvasRef}
        width={600}
        height={160}
        className="block w-full cursor-crosshair touch-none select-none invert"
        style={{ aspectRatio: "600/160" }}
        onMouseDown={startDraw}
        onMouseMove={draw}
        onMouseUp={endDraw}
        onMouseLeave={endDraw}
        onTouchStart={startDraw}
        onTouchMove={draw}
        onTouchEnd={endDraw}
      />
      {!hasContent && (
        <p className="absolute inset-0 flex items-center justify-center text-muted-foreground text-base pointer-events-none select-none">
          Draw your signature here
        </p>
      )}
      {hasContent && (
        <button
          onClick={clear}
          className="lettering absolute right-1 top-1 inline-flex h-11 items-center gap-1.5 border border-input bg-card px-3 text-lg text-primary hover:bg-accent"
          title="Clear and redraw"
          aria-label="Clear and redraw"
        >
          <Trash2 className="h-4 w-4" /> Clear
        </button>
      )}
    </div>
  );
}

// ── Type Signature Renderer ──────────────────────────────────────────────────
function renderTypedSignature(name: string): string {
  const canvas = document.createElement("canvas");
  canvas.width = 600;
  canvas.height = 160;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#18181b";
  ctx.fillRect(0, 0, 600, 160);
  ctx.font = "italic 48px Georgia, serif";
  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillText(name, 300, 88);
  // underline
  const metrics = ctx.measureText(name);
  const lineY = 116;
  const lineX = 300 - metrics.width / 2;
  ctx.beginPath();
  ctx.moveTo(lineX, lineY);
  ctx.lineTo(lineX + metrics.width, lineY);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  return canvas.toDataURL("image/png");
}

// ── Layout pieces ────────────────────────────────────────────────────────────

/** A page with one message on it: signed, nothing to sign, not found. */
function MessagePage({ children }: { children: ReactNode }) {
  return (
    <PageShell width="medium">
      <div className="mx-auto max-w-2xl border-4 border-maroon bg-card p-1">
        <div className="border border-maroon px-4 py-8 text-center sm:px-8 sm:py-10">{children}</div>
      </div>
    </PageShell>
  );
}

/** One ruled section of the agreement document. */
function DocSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-maroon px-4 py-5 sm:px-8 sm:py-6">
      <h3 className="lettering mb-3 text-2xl font-normal">{title}</h3>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0 border-t border-border pt-2">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="font-bold [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

function Missing({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-[0.9375rem] font-semibold text-warning">
      <AlertCircle className="h-4 w-4 shrink-0" /> {children}
    </p>
  );
}

export default function AgreementPage() {
  const { rentalId } = useParams<{ rentalId: string }>();
  const [, navigate] = useLocation();
  const { user, isLoading: authLoading } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [signMode, setSignMode] = useState<SignMode>("draw");
  const [drawDataUrl, setDrawDataUrl] = useState<string | null>(null);
  const [typedName, setTypedName] = useState("");
  const [legalName, setLegalName] = useState("");
  const [pickupDate, setPickupDate] = useState("");
  const [pickupTime, setPickupTime] = useState("09:00");
  const [agreed, setAgreed] = useState(false);
  const [signed, setSigned] = useState(false);

  useEffect(() => {
    if (authLoading) return;
    if (!user) navigate(loginPath());
    else if (user.role === "admin") navigate("/admin");
  }, [user, authLoading, navigate]);

  // The confirmation is far shorter than the agreement it replaces, so without
  // this the renter would be left looking at the footer.
  useEffect(() => {
    if (signed) window.scrollTo({ top: 0, behavior: "instant" });
  }, [signed]);

  const { data, isLoading, error } = useQuery<AgreementData>({
    queryKey: ["/api/agreements", rentalId],
    queryFn: async () => {
      const res = await fetch(`/api/agreements/${rentalId}`, { credentials: "include" });
      if (!res.ok) {
        const body = await res.json() as { message: string };
        throw new Error(body.message);
      }
      return res.json() as Promise<AgreementData>;
    },
    enabled: !!rentalId && !!user,
    refetchOnMount: "always", // the terms can have changed since the last visit
  });

  // An active rental whose terms changed. It keeps its dates and asks for no new first payment.
  const isAmendment = !!data && needsNewSignature(data.rental);

  // Start from the pickup time already on the rental, if it is still ahead.
  useEffect(() => {
    const at = data?.rental.pickupDate ? new Date(data.rental.pickupDate) : null;
    if (!at || at.getTime() < Date.now() || pickupDate) return;
    const pad = (n: number) => String(n).padStart(2, "0");
    setPickupDate(`${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`);
    setPickupTime(`${pad(at.getHours())}:${pad(at.getMinutes())}`);
  }, [data]);

  const signMut = useMutation({
    mutationFn: async () => {
      const sigDataUrl = signMode === "draw" ? drawDataUrl : (typedName.trim() ? renderTypedSignature(typedName.trim()) : null);
      if (!sigDataUrl) throw new Error("Please provide your signature");
      if (!legalName.trim() || legalName.trim().split(" ").length < 2) throw new Error("Please enter your full legal name (first and last)");
      if (!isAmendment && !pickupDate) throw new Error("Please select a preferred pickup date");

      const res = await apiRequest("POST", `/api/agreements/${rentalId}/sign`, {
        signedByName: legalName.trim(),
        signatureImage: sigDataUrl,
        ...(isAmendment ? {} : { pickupDate: new Date(`${pickupDate}T${pickupTime}:00`).toISOString() }),
        agreementVersion: data!.rental.agreementVersion,
        agreed: true,
      });
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/dashboard"] });
      qc.invalidateQueries({ queryKey: ["/api/rentals", rentalId] });
      qc.invalidateQueries({ queryKey: ["/api/agreements", rentalId] });
      setSigned(true);
      toast({ title: "Agreement signed!", description: isAmendment ? "A confirmation email has been sent. Your rental carries on." : "A confirmation email has been sent. Your next step is your first payment." });
    },
    onError: (err: Error) => {
      toast({ title: "Error signing agreement", description: serverMessage(err, "Please try again."), variant: "destructive" });
    },
  });

  if (authLoading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (isLoading) {
    return (
      <PageShell width="medium" footer={false} className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-40 w-full" />
      </PageShell>
    );
  }

  if (error || !data) {
    return (
      <MessagePage>
        <AlertTriangle className="mx-auto mb-4 h-12 w-12 text-destructive" />
        <h1 className="mb-3 text-[1.75rem] uppercase leading-tight">Agreement Not Found</h1>
        <p className="mb-6 text-[1.0625rem]">{error instanceof Error ? error.message : "Unable to load agreement."}</p>
        <Button size="lg" onClick={() => navigate("/dashboard")}>Back to Dashboard</Button>
      </MessagePage>
    );
  }

  const { trailer, company } = data;
  // As the renter is asked to sign it. A higher price waits for the signature.
  const rental = termsToSign(data.rental);
  const isAlreadySigned = !canBeSigned(rental);
  // Once the first payment is in, the deposit is what was collected then, whatever the rate is now.
  const depositText = !rental.depositPaid
    ? `${formatCents(firstPaymentBreakdown(rental).depositCents)} (one month, refundable)`
    : rental.depositAmount != null ? `${formatCents(rental.depositAmount)} (held, refundable)` : "Held, as stated in the earlier agreement";
  const awaitingPayment = (signed && rental.status === "pending_agreement") || (rental.status === "pending_payment" && !rental.depositPaid);
  const planCents = servicePlanCents(rental);
  const totalMonthly = monthlyTotalCents(rental);
  const today = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });

  // The link in an earlier email still opens after the rental has ended.
  if (!signed && isClosed(rental)) {
    return (
      <MessagePage>
        <FileText className="mx-auto mb-4 h-12 w-12 text-primary" />
        <h1 className="mb-3 text-[1.75rem] uppercase leading-tight">Nothing to Sign</h1>
        <p className="mb-6 text-[1.0625rem]">
          {rental.status === "cancelled" ? "This rental was cancelled." : "This rental is completed."}
        </p>
        <Button size="lg" onClick={() => navigate("/dashboard")}>Go to Dashboard</Button>
      </MessagePage>
    );
  }

  // Success / already signed state
  if (signed || isAlreadySigned) {
    return (
      <MessagePage>
        <CheckCircle className="mx-auto mb-4 h-14 w-14 text-success" />
        <h1 className="mb-3 text-[1.75rem] uppercase leading-tight">Agreement Signed</h1>
        <p className="text-[1.0625rem]">
          {isAlreadySigned && !signed
            ? "This agreement was previously signed."
            : `Signed by ${legalName || (rental.signedByName ?? "you")}.`}
        </p>
        {awaitingPayment && (
          <div className="mx-auto mt-6 max-w-md border-t border-brass pt-5 text-left">
            <p className="mb-3">Your first payment is due before pickup. {refundRule(rental)}{rental.reserveFeeAmount == null ? ` ${RESERVE_RULE}` : ""}</p>
            <FirstPaymentLines rental={rental} totalLabel="Total due before pickup" />
          </div>
        )}
        {isAlreadySigned && <div className="mx-auto max-w-md"><SignedAgreement rental={rental} /></div>}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          {awaitingPayment && (
            <Button variant="rent" size="lg" onClick={() => navigate(`/dashboard/payment/${rental.id}`)}>
              Make First Payment
            </Button>
          )}
          <Button variant={awaitingPayment ? "outline" : "default"} size="lg" onClick={() => navigate("/dashboard")}>
            Go to Dashboard
          </Button>
        </div>
      </MessagePage>
    );
  }

  const hasSig = signMode === "draw" ? !!drawDataUrl : typedName.trim().length >= 2;
  const isReady = hasSig && legalName.trim().split(" ").length >= 2 && (isAmendment || !!pickupDate) && agreed && !signMut.isPending;

  return (
    <PageShell width="medium">
      <PageTitle
        kicker={<BackLink href="/dashboard">Back to dashboard</BackLink>}
        title={isAmendment ? "Sign Your Updated Rental Agreement" : "Sign Your Rental Agreement"}
        lead={isAmendment
          ? "The terms of your active rental have changed. Read the updated agreement below and sign it. It replaces the earlier one, and your rental carries on in the meantime."
            + (hasPendingPrice(data.rental) ? ` Monthly billing stays at ${formatCents(monthlyTotalCents(data.rental))} until you sign.` : "")
          : "Read the full agreement below, provide your signature, and choose a pickup date."}
      />

      {/* Summary strip */}
      <div className="mb-6 grid gap-x-6 gap-y-4 border-y border-brass py-4 md:grid-cols-[1.6fr_1fr_1fr]">
        <UnitHeading as="p" label={formatUnitLabel(trailer)}>
          <p className="mt-1 [overflow-wrap:anywhere]">VIN {trailer?.vin ?? "N/A"}</p>
        </UnitHeading>
        <div>
          <p className="lettering text-lg text-muted-foreground">Lessee</p>
          <p className="mt-1 font-bold">{company?.name ?? "—"}</p>
        </div>
        <div>
          <p className="lettering text-lg text-muted-foreground">Monthly Rate</p>
          <p className="mt-1 font-bold">
            ${(rental.monthlyRate / 100).toLocaleString()}/mo{planCents > 0 ? ` + ${formatCents(planCents)} ${SERVICE_PLAN.name.toLowerCase()}` : ""}
          </p>
        </div>
      </div>

      {/* Agreement document */}
      <div className="mb-8 border-4 border-maroon bg-card p-1">
        <div className="border border-maroon">
          <div className="px-4 py-5 sm:px-8 sm:py-6">
            <div className="flex flex-wrap items-start justify-between gap-4 text-[0.9375rem]">
              <div>
                <p className="font-display text-xl text-heading">{COMPANY.name.toUpperCase()}</p>
                <p>Mailing address: {COMPANY.fullAddress}</p>
                <p>Pickup and return yard: {YARD.fullAddress}, {YARD.landmark}</p>
                <p>{COMPANY.email}</p>
              </div>
              <div className="sm:text-right">
                <p>Date: {today}</p>
                <p>Ref: {rental.id.slice(-8).toUpperCase()}{rental.agreementVersion > 1 ? `, version ${rental.agreementVersion}` : ""}</p>
              </div>
            </div>
            <PinstripeRule className="mt-5" />
            <h2 className="mt-4 text-center text-2xl uppercase leading-tight">Equipment Rental Agreement</h2>
          </div>

          <DocSection title="Parties">
            <div className="grid grid-cols-1 gap-6 text-[0.9375rem] md:grid-cols-2">
              <div>
                <p className="mb-1 font-bold">LESSOR (Owner)</p>
                <p>{COMPANY.name}</p>
                <p>Mailing address: {COMPANY.fullAddress}</p>
                <p>Yard: {YARD.fullAddress}, {YARD.landmark}</p>
              </div>
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="mb-1 font-bold">LESSEE (Renter)</p>
                <p>{company?.name ?? "N/A"}</p>
                {company?.ownerName && <p>{company.ownerName}</p>}
                {company?.address && <p>{company.address}</p>}
                {company?.email && <p>{company.email}</p>}
                {company?.dotNumber && <p>DOT: {company.dotNumber}</p>}
              </div>
            </div>
          </DocSection>

          <DocSection title="Equipment">
            <dl className="grid grid-cols-2 gap-x-5 gap-y-4 text-[0.9375rem] md:grid-cols-4">
              <Fact label="Type">{trailer ? formatTypeLabel(trailer.type) : "N/A"}</Fact>
              <Fact label="VIN">{trailer?.vin ?? "N/A"}</Fact>
              {trailer?.make && <Fact label="Make / Model">{trailer.make} {trailer.model ?? ""}</Fact>}
              {trailer?.unitNumber && <Fact label="Unit">{trailer.unitNumber}</Fact>}
              {trailer?.year && <Fact label="Year">{trailer.year}</Fact>}
              <Fact label="Monthly Rate">${(rental.monthlyRate / 100).toLocaleString()}</Fact>
              <Fact label="Security Deposit">{depositText}</Fact>
              {planCents > 0 && (
                <Fact label={SERVICE_PLAN.name}>
                  {formatCents(planCents)}/month · {formatCents(totalMonthly)} total
                  <span className="block text-sm font-medium">{servicePlanSummary(trailer?.type)}</span>
                </Fact>
              )}
            </dl>
          </DocSection>

          <DocSection title="Terms &amp; Conditions">
            <div className="space-y-4 leading-relaxed">
              {agreementClauses(rental, trailer).map((clause, i) => (
                <div key={clause.title}>
                  <p className="mb-1 font-bold uppercase">{i + 1}. {clause.title}</p>
                  <p>{clause.text}</p>
                </div>
              ))}
            </div>
          </DocSection>
        </div>
      </div>

      {/* Signature section */}
      <Panel title="Electronic Signature" className="[&>*+*]:mt-6">
        {/* Mode toggle */}
        <div className="grid grid-cols-2 gap-2 sm:flex">
          {([
            { mode: "draw", icon: PenLine, label: "Draw Signature" },
            { mode: "type", icon: Type, label: "Type Signature" },
          ] as const).map(({ mode, icon: Icon, label }) => (
            <Button
              key={mode}
              variant={signMode === mode ? "default" : "outline"}
              className="px-1 text-lg sm:px-4 sm:text-xl"
              aria-pressed={signMode === mode}
              onClick={() => setSignMode(mode)}
            >
              <Icon /> {label}
            </Button>
          ))}
        </div>

        {/* Signature input */}
        {signMode === "draw" ? (
          <div>
            <SignatureCanvas onChange={setDrawDataUrl} />
            <p className="mt-1.5 text-sm text-muted-foreground">Draw your signature with mouse or touch.{drawDataUrl ? " Press Clear to start again." : ""}</p>
          </div>
        ) : (
          <div>
            <Input
              value={typedName}
              onChange={e => setTypedName(e.target.value)}
              placeholder="Type your name to generate a signature"
              className="h-16 bg-background text-center font-serif text-2xl italic placeholder:text-base md:text-2xl"
            />
            {typedName.trim() && (
              <p className="mt-1.5 text-center text-sm text-muted-foreground">
                Preview — your name will be rendered as a signature image
              </p>
            )}
          </div>
        )}

        {/* Legal name field */}
        <div>
          <label className="mb-2 block font-bold">
            Full Legal Name *
          </label>
          <Input
            value={legalName}
            onChange={e => setLegalName(e.target.value)}
            placeholder="First and last name"
            className="md:text-base"
          />
          <p className="mt-1.5 text-sm text-muted-foreground">
            Type your full legal name as it appears on your ID. This will appear on the signed agreement.
          </p>
        </div>

        {/* Pickup date/time */}
        {!isAmendment && <div>
          <p className="mb-1 font-bold">Preferred Pickup Date &amp; Time</p>
          <p className="mb-3 text-[0.9375rem]">Pick up from our yard: {YARD.fullAddress}, {YARD.landmark} · {COMPANY.hours}</p>
          <div className="flex flex-col gap-4 sm:flex-row">
            <div className="flex-1">
              <label className="mb-1.5 block text-sm font-semibold">Date</label>
              <Input
                type="date"
                value={pickupDate}
                min={new Date(Date.now() + 86400000).toISOString().split("T")[0]}
                onChange={e => setPickupDate(e.target.value)}
              />
            </div>
            <div className="w-full sm:w-40">
              <label className="mb-1.5 block text-sm font-semibold">Time</label>
              <Input
                type="time"
                value={pickupTime}
                min="08:00"
                max="17:00"
                onChange={e => setPickupTime(e.target.value)}
              />
            </div>
          </div>
        </div>}

        {/* Agreement checkbox */}
        <div className="flex items-start gap-3 border border-input bg-secondary p-4">
          <Checkbox id="agree" checked={agreed} onCheckedChange={v => setAgreed(v === true)} className="mt-0.5 h-6 w-6" />
          <label htmlFor="agree" className="cursor-pointer leading-relaxed">
            I, <strong>{legalName.trim() || "[your full name]"}</strong>, representing{" "}
            <strong>{company?.name ?? "my company"}</strong>, confirm that I have read and agree to all terms of this Rental Agreement. I understand that this constitutes a legally binding electronic signature under the Electronic Signatures in Global and National Commerce Act (ESIGN).
          </label>
        </div>

        <p>Date of signing: <strong>{today}</strong></p>

        {/* Validation hints */}
        <div className="space-y-1">
          {!hasSig && <Missing>Signature required</Missing>}
          {legalName.trim().split(" ").length < 2 && <Missing>Full legal name required (first and last)</Missing>}
          {!isAmendment && !pickupDate && <Missing>Pickup date required</Missing>}
          {!agreed && <Missing>Tick the box above to agree to the terms</Missing>}
        </div>

        {/* Submit */}
        <Button
          variant="rent"
          size="xl"
          className="w-full"
          onClick={() => signMut.mutate()}
          disabled={!isReady}
        >
          {signMut.isPending ? (
            <><Loader2 className="animate-spin" /> Submitting Signature…</>
          ) : signMut.isSuccess ? (
            <><CheckCircle /> Signed</>
          ) : (
            <>Sign Agreement &amp; Submit</>
          )}
        </Button>

        <p className="text-center text-sm text-muted-foreground">
          Your signature, IP address, and timestamp are recorded securely.
        </p>
      </Panel>
    </PageShell>
  );
}
