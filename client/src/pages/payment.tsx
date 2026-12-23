import { useState, useEffect, useRef, type ReactNode } from "react";
import { useParams, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import { ShieldCheck, Lock, CheckCircle, AlertTriangle } from "lucide-react";
import { loadStripe, type Appearance, type PaymentIntentResult } from "@stripe/stripe-js";
import {
  Elements,
  PaymentElement,
  useStripe,
  useElements,
} from "@stripe/react-stripe-js";
import { RENEWAL_TERMS_VERSION } from "@shared/renewal";
import { RESERVE_FEE_CENTS, RESERVE_HOLD_DAYS, RESERVE_HOLD_HOURS, firstPaymentDueCents, formatCents, refundRule, type PricedRental } from "@shared/pricing";
import { canReserve, owesFirstPayment } from "@shared/rental-rules";
import FirstPaymentLines from "@/components/first-payment-lines";
import HoldNotice from "@/components/hold-notice";
import RenewalTerms from "@/components/renewal-terms";
import UnitHeading from "@/components/unit-heading";
import { BackLink, Notice, PageTitle, Panel, RateLine } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";

// ── Types ────────────────────────────────────────────────────────────────────

// What the server says the renter is paying. For the first payment, `priced`
// holds the figures `amount` was computed from.
interface IntentData {
  clientSecret: string;
  amount: number;
  priced: PricedRental | null;
}

/** The two ways to start: everything now, or the reserve fee and the rest within its days. */
type Way = "full" | "reserve";

// GET /api/rentals/:id/payment-status
interface PaymentStatus {
  trailerLabel: string;
  engineHoursIncluded: boolean;
  status: string;
  depositPaid: boolean;
  monthlyRate: number;
  servicePlanMonthly: number;
  reserveFeeAmount: number | null;
  reservePaidAt: string | null;
  reservedUntil: string | null;
  reserveLapsedAt: string | null;
  serverNow: string;
}

// The payment went through on an earlier visit; nothing is left to pay.
interface AlreadyPaid {
  alreadyPaid: true;
  outcome: string;
}

const ACCEPTED_OUTCOMES = ["activated", "recorded", "already_paid"];

type PaymentResult = "active" | "reserved" | "activating" | "processing" | "refund";

// Stripe draws its fields in its own frame, which cannot read the site's CSS
// variables or fonts, so the paper colours from index.css are repeated here.
const STRIPE_APPEARANCE: Appearance = {
  theme: "stripe",
  variables: {
    colorPrimary: "#4D242A",
    colorBackground: "#FFFBF1",
    colorText: "#1C1512",
    colorTextSecondary: "#5A473C",
    colorTextPlaceholder: "#5A473C",
    colorDanger: "#A3221B",
    fontFamily: "Arial, Helvetica, sans-serif",
    fontSizeBase: "16px",
    borderRadius: "0px",
  },
  rules: {
    ".Input": { border: "1px solid #7D6250", boxShadow: "none" },
    ".Input:focus": { border: "1px solid #4D242A", boxShadow: "0 0 0 2px #8A5E10" },
    ".Label": { fontWeight: "600" },
    ".Tab": { border: "1px solid #7D6250", boxShadow: "none" },
    ".Tab--selected": { border: "2px solid #4D242A", boxShadow: "none" },
    ".Block": { border: "1px solid #7D6250", boxShadow: "none" },
  },
};

// ── Shared pieces of the checkout layout ────────────────────────────────────

// The first payment is what enrols the renter in automatic monthly billing
// (the server starts the subscription at pickup), so the
// renewal terms and the consent checkbox come before the card fields and the
// Pay button, at normal size and colour, and the button stays disabled until ticked.
function RenewalConsentBox({ rental, ...consent }: { rental: PricedRental } & ConsentProps) {
  return (
    <Panel title="Monthly billing" className="[&>*+*]:mt-3">
      <RenewalTerms monthlyRate={rental.monthlyRate} servicePlanMonthly={rental.servicePlanMonthly ?? 0}>
        Today you pay the first payment above.
      </RenewalTerms>
      <ConsentTick id="deposit-renewal-consent" label="I agree to these automatic renewal terms" {...consent} />
    </Panel>
  );
}

interface ConsentProps {
  agreed: boolean;
  onAgreedChange: (agreed: boolean) => void;
}

function ConsentTick({ id, label, agreed, onAgreedChange }: ConsentProps & { id: string; label: string }) {
  return (
    <div className="flex items-start gap-3">
      <Checkbox id={id} checked={agreed} onCheckedChange={v => onAgreedChange(v === true)} className="mt-3" />
      <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center font-bold leading-snug">{label}</label>
    </div>
  );
}

function PaymentSummary({ rental, hoursIncluded }: { rental: PricedRental; hoursIncluded: boolean }) {
  return (
    <Panel title="First payment">
      <FirstPaymentLines rental={rental} totalLabel="Total due today" />
      <p className="mt-3 text-[0.9375rem] text-muted-foreground">
        {refundRule(rental)} No mileage fees.{hoursIncluded ? " Reefer engine hours are included." : ""}
      </p>
    </Panel>
  );
}

function ReserveSummary({ rental, ...consent }: { rental: PricedRental } & ConsentProps) {
  return (
    <Panel title={`Reserve for ${RESERVE_HOLD_DAYS} days`} className="[&>*+*]:mt-3">
      <dl className="text-base">
        <RateLine label="Reserve fee, due today">{formatCents(RESERVE_FEE_CENTS)}</RateLine>
        <RateLine label={`Rest of your first payment, due within ${RESERVE_HOLD_DAYS} days`}>{formatCents(firstPaymentDueCents({ ...rental, reserveFeeAmount: RESERVE_FEE_CENTS }))}</RateLine>
      </dl>
      <p>
        We hold the trailer for you for {RESERVE_HOLD_HOURS} hours from the moment you pay. The fee is taken off your first payment. If you do not pay the rest within the {RESERVE_HOLD_HOURS} hours, the hold ends, the rental is cancelled and the trailer is released.
      </p>
      <ConsentTick id="reserve-fee-consent" label={`I understand that the ${formatCents(RESERVE_FEE_CENTS)} is not refunded, whether I cancel or do not pay the rest in time`} {...consent} />
    </Panel>
  );
}

function ChooseWay({ rental, way, onChange, disabled }: { rental: PricedRental; way: Way; onChange: (way: Way) => void; disabled: boolean }) {
  const options: { value: Way; title: string; text: string }[] = [
    { value: "full", title: `Pay in full: ${formatCents(firstPaymentDueCents(rental))}`, text: "Your trailer is ready for pickup. Everything is refunded if you cancel before pickup." },
    { value: "reserve", title: `Reserve for ${RESERVE_HOLD_DAYS} days: ${formatCents(RESERVE_FEE_CENTS)}`, text: `Taken off your first payment. Pay the rest within ${RESERVE_HOLD_HOURS} hours. Not refunded.` },
  ];
  return (
    <RadioGroup aria-label="How you want to start" value={way} onValueChange={v => onChange(v as Way)} disabled={disabled} className="mb-6 grid gap-3 sm:grid-cols-2">
      {options.map(o => (
        <label key={o.value} htmlFor={`way-${o.value}`} className={`flex cursor-pointer items-start gap-3 border-2 bg-card p-4 ${way === o.value ? "border-maroon" : "border-input"}`}>
          <RadioGroupItem value={o.value} id={`way-${o.value}`} className="mt-1" />
          <span>
            <span className="lettering block text-2xl leading-tight text-heading">{o.title}</span>
            <span className="text-[0.9375rem]">{o.text}</span>
          </span>
        </label>
      ))}
    </RadioGroup>
  );
}

function PayButton({ total, disabled, processing }: { total: number; disabled: boolean; processing?: boolean }) {
  return (
    <Button
      type="submit"
      variant="rent"
      size="xl"
      className="w-full"
      disabled={disabled}
    >
      <Lock />
      {processing ? "Processing payment…" : `Pay ${formatCents(total)} securely`}
    </Button>
  );
}

function TrustLine() {
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
      <span className="flex items-center gap-1"><ShieldCheck className="h-4 w-4" /> SSL encrypted</span>
      <span aria-hidden>·</span>
      <span>Powered by Stripe</span>
      <span aria-hidden>·</span>
      <span className="flex items-center gap-1"><Lock className="h-4 w-4" /> PCI compliant</span>
    </div>
  );
}

// Stripe's script or its card fields did not load: a blocked or lost
// connection, or a fault at Stripe. Loading the page again asks for the same payment.
function CardFormFailed() {
  return (
    <Notice tone="danger" title="The card form could not load">
      <p>You have not been charged. Check your connection and try again. If it keeps happening, contact us.</p>
      <Button type="button" className="mt-3" onClick={() => window.location.reload()}>Try Again</Button>
    </Notice>
  );
}

// ── Pre-consent layout ──────────────────────────────────────────────────────

// The PaymentIntent cannot be created until the renter has agreed to the terms
// in `terms`, and Stripe's PaymentElement cannot mount without one, so until
// then the same layout is shown with the card slot explained and the Pay button
// disabled.
function PreConsentForm({ terms, total, preparing }: { terms: ReactNode; total: number; preparing: boolean }) {
  return (
    <form onSubmit={e => e.preventDefault()} className="space-y-6">
      {terms}
      <Panel title="Card details">
        {preparing ? (
          <Skeleton className="h-24" />
        ) : (
          <p className="text-[0.9375rem]">
            Card details load after you tick the box above.
          </p>
        )}
      </Panel>

      <PayButton total={total} disabled />
      <TrustLine />
    </form>
  );
}

// ── Stripe checkout form ────────────────────────────────────────────────────

function CheckoutForm({ rentalId, terms, amount, agreed, onDone }: {
  rentalId: string;
  terms: ReactNode;
  amount: number;
  agreed: boolean;
  onDone: (result: PaymentResult) => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [card, setCard] = useState<"loading" | "ready" | "failed">("loading");
  const [isProcessing, setIsProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements || !agreed || card !== "ready") return;
    setIsProcessing(true);
    setErrorMsg(null);

    // Confirm the payment using Stripe.js
    let confirmed: PaymentIntentResult;
    try {
      confirmed = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: `${window.location.origin}/dashboard?payment=success&rentalId=${encodeURIComponent(rentalId)}` },
        redirect: "if_required",
      });
    } catch (err) {
      console.error("[payment] the payment could not be confirmed:", err);
      setErrorMsg("Payment could not be completed. Please try again.");
      setIsProcessing(false);
      return;
    }
    const { error, paymentIntent } = confirmed;

    if (error) {
      setErrorMsg(error.message ?? "Payment failed. Please check your card details.");
      setIsProcessing(false);
      return;
    }

    if (paymentIntent?.status === "succeeded") {
      // Notify our backend to activate the rental
      try {
        const res = await apiRequest("POST", "/api/stripe/payment-succeeded", {
          rentalId,
          paymentIntentId: paymentIntent.id,
        });
        const { success, reserved } = await res.json() as { success: boolean; reserved?: boolean };
        onDone(!success ? "refund" : reserved ? "reserved" : "active");
      } catch {
        // Paid in Stripe, but our server could not be told; its webhook will be
        onDone("activating");
      }
    } else if (paymentIntent?.status === "processing") {
      onDone("processing");
    } else {
      setErrorMsg("Payment could not be completed. Please try again.");
      setIsProcessing(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {terms}

      {/* Stripe card element */}
      <Panel title="Card details">
        {card === "failed" ? <CardFormFailed /> : (
          <PaymentElement
            options={{
              layout: "tabs",
            }}
            onReady={() => setCard("ready")}
            onLoadError={() => setCard("failed")}
          />
        )}
      </Panel>

      {errorMsg && (
        <Notice tone="danger" title={errorMsg} />
      )}

      <PayButton
        total={amount}
        disabled={isProcessing || !stripe || !elements || !agreed || card !== "ready"}
        processing={isProcessing}
      />
      <TrustLine />
    </form>
  );
}

// ── Main payment page ────────────────────────────────────────────────────────

export default function PaymentPage() {
  const { rentalId } = useParams<{ rentalId: string }>();
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const [stripePromise, setStripePromise] = useState<ReturnType<typeof loadStripe> | null>(null);
  const [stripeFailed, setStripeFailed] = useState(false);
  const [intentData, setIntentData] = useState<IntentData | null>(null);
  const [intentError, setIntentError] = useState<string | null>(null);
  const [result, setResult] = useState<PaymentResult | null>(null);
  // Consent to the automatic renewal terms. Lives here because it gates the
  // PaymentIntent request and is also the Pay button's enable condition.
  const [agreed, setAgreed] = useState(false);
  const [way, setWay] = useState<Way>("full");
  // One create-deposit-intent request at a time: tick / untick / tick before
  // the first response would otherwise create a second PaymentIntent.
  const creatingIntent = useRef(false);
  // The same, for the page: the other way to start cannot be chosen meanwhile, or this one's answer would land under it.
  const [preparing, setPreparing] = useState(false);

  // Redirect if not authenticated
  useEffect(() => {
    if (authLoading) return;
    if (!user) navigate(loginPath());
    else if (user.role === "admin") navigate("/admin");
  }, [user, authLoading, navigate]);

  // Load Stripe publishable key
  const { data: configData, isError: configFailed } = useQuery<{ publishableKey: string }>({
    queryKey: ["/api/stripe/config"],
    queryFn: async () => {
      const res = await fetch("/api/stripe/config", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load Stripe config");
      return res.json() as Promise<{ publishableKey: string }>;
    },
    enabled: !!user,
  });

  // Load rental info
  const { data: rentalData, isFetchedAfterMount } = useQuery<PaymentStatus>({
    queryKey: ["/api/rentals", rentalId, "payment-status"],
    queryFn: async () => {
      const res = await fetch(`/api/rentals/${rentalId}/payment-status`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load rental");
      return res.json() as Promise<PaymentStatus>;
    },
    enabled: !!user && !!rentalId,
    refetchOnMount: "always",
  });
  // The rental may have been signed or changed since the last visit, so what
  // that visit left in the cache is not used.
  const rental = isFetchedAfterMount ? rentalData : undefined;

  // Initialize Stripe
  useEffect(() => {
    if (configData?.publishableKey) {
      const loading = loadStripe(configData.publishableKey);
      loading.catch(() => setStripeFailed(true));
      setStripePromise(loading);
    }
  }, [configData]);

  // Create PaymentIntent once the renter has agreed to the renewal terms
  // (only once — guard prevents duplicate creation if rental data re-fetches
  // or the checkbox is toggled). The consent and terms version travel with
  // the request so the server records them before the intent exists.
  useEffect(() => {
    if (!stripePromise || !rentalId || !user) return;
    if (rental && rental.depositPaid) {
      setResult("active");
      return;
    }
    if (rental?.reserveLapsedAt) {
      setIntentError("Your reservation has ended, so this rental was cancelled and the trailer was released. Contact us if you still want a trailer.");
      return;
    }
    if (intentData) return; // already have a live PaymentIntent, don't create another
    if (rental && !owesFirstPayment(rental)) {
      setIntentError(`This rental is not waiting for its first payment. Your dashboard shows the next step.`);
      return;
    }
    if (!rental) return; // wait until rental data loads before creating PI
    if (!rental.monthlyRate || rental.monthlyRate <= 0) {
      // Same check the server makes; surfaced here because the terms box needs the rate
      setIntentError("Monthly rate not set on this rental. Contact us before paying.");
      return;
    }
    if (!agreed) return; // the server refuses to create an intent without consent
    if (creatingIntent.current) return;

    creatingIntent.current = true;
    setPreparing(true);
    (async () => {
      try {
        const res = way === "reserve"
          ? await apiRequest("POST", "/api/stripe/create-reserve-intent", { rentalId, feeConsent: true })
          : await apiRequest("POST", "/api/stripe/create-deposit-intent", { rentalId, renewalConsent: true, renewalTermsVersion: RENEWAL_TERMS_VERSION });
        const data = await res.json() as ({ clientSecret: string; amount: number } & Partial<PricedRental>) | AlreadyPaid;
        if ("alreadyPaid" in data) handleDone(data.outcome === "reserved" ? "reserved" : ACCEPTED_OUTCOMES.includes(data.outcome) ? "active" : "refund");
        else setIntentData({ clientSecret: data.clientSecret, amount: data.amount, priced: data.monthlyRate ? { ...data, monthlyRate: data.monthlyRate } : null });
      } catch (err) {
        // apiRequest throws on every non-2xx; the server's own message
        // ("Renewal terms changed; reload and review them", "Deposit already
        // paid", ...) is what the renter needs to see.
        setIntentError(serverMessage(err, "Failed to initialize payment. Please refresh the page."));
      } finally {
        creatingIntent.current = false;
        setPreparing(false);
      }
    })();
  }, [stripePromise, rentalId, user, rental, intentData, agreed, way]);

  function handleDone(outcome: PaymentResult) {
    setResult(outcome);
    // The dashboard caches under this key with staleTime Infinity; without the
    // invalidation it would still ask for the first payment after paying.
    queryClient.invalidateQueries({ queryKey: ["/api/dashboard"] });
    queryClient.invalidateQueries({ queryKey: ["/api/rentals"] });
  }

  const RESULT_COPY: Record<PaymentResult, { title: string; body: string }> = {
    active: { title: "Payment received", body: "We received your first payment. The next step is to pick up your trailer; your 30 days start that day. A confirmation email is on its way." },
    reserved: { title: "Trailer reserved", body: `We received your reserve fee and hold the trailer for you for ${RESERVE_HOLD_DAYS} days. Pay the rest of your first payment from your dashboard by then, or the rental is cancelled. A confirmation email with the exact time is on its way.` },
    activating: { title: "Payment received", body: "We received your payment. Your rental will be updated shortly. Please do not pay again; contact us if it has not changed within an hour." },
    processing: { title: "Payment processing", body: "Your bank is still processing this payment. We will email you when it clears. Please do not pay again." },
    refund: { title: "Payment received, rental not active", body: "This rental can no longer take a payment. Our team has been alerted and will contact you about a refund." },
  };

  if (authLoading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  const consent = { agreed, onAgreedChange: setAgreed };
  const terms = rental && (way === "reserve"
    ? <ReserveSummary rental={rental} {...consent} />
    : (
      <>
        <PaymentSummary rental={intentData?.priced ?? rental} hoursIncluded={rental.engineHoursIncluded} />
        <RenewalConsentBox rental={intentData?.priced ?? rental} {...consent} />
      </>
    ));
  // Each way has its own terms to agree to and its own payment; the server closes the other one's page.
  const choose = (next: Way) => {
    setWay(next);
    setAgreed(false);
    setIntentData(null);
  };

  return (
    <PageShell width="narrow">
      {/* Back link */}
      <BackLink href="/dashboard">Back to dashboard</BackLink>

      {/* Success state */}
      {result ? (
        <div className="border-4 border-maroon bg-card p-1">
          <div className="border border-maroon px-4 py-8 text-center sm:px-8">
            {result === "refund"
              ? <AlertTriangle className="mx-auto mb-4 h-14 w-14 text-warning" />
              : <CheckCircle className="mx-auto mb-4 h-14 w-14 text-success" />}
            <h1 className="mb-3 text-[1.75rem] uppercase leading-tight">{RESULT_COPY[result].title}</h1>
            <p className="mb-6 text-[1.0625rem]">{RESULT_COPY[result].body}</p>
            <Button size="lg" onClick={() => navigate("/dashboard")}>Go to Dashboard</Button>
          </div>
        </div>
      ) : (
        <>
          {/* Header */}
          <PageTitle
            title="First Payment"
            lead="First month's rent and a refundable deposit, due before pickup"
            className="mb-5"
          />
          <div className="mb-5"><UnitHeading as="h2" label={rental?.trailerLabel ?? "Trailer Rental"} /></div>

          {/* Trust badges */}
          <ul className="mb-6 flex flex-wrap gap-x-5 gap-y-1.5 border-y border-brass py-2.5 text-[0.9375rem] font-semibold">
            {[
              { icon: ShieldCheck, text: "No mileage fees" },
              { icon: Lock, text: "Secure payment" },
              { icon: CheckCircle, text: "Refundable one-month deposit" },
            ].map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-1.5">
                <Icon className="h-4 w-4 shrink-0 text-primary" />
                {text}
              </li>
            ))}
          </ul>

          {/* Error state */}
          {intentError ? (
            <Notice tone="danger" title={intentError}>
              <Button className="mt-3" onClick={() => navigate("/dashboard")}>
                Return to Dashboard
              </Button>
            </Notice>
          ) : stripeFailed || configFailed ? (
            <CardFormFailed />
          ) : !stripePromise || !rental ? (
            <div className="space-y-4">
              <Skeleton className="h-24" />
              <Skeleton className="h-32" />
              <Skeleton className="h-12" />
            </div>
          ) : (
            <>
              {rental.status === "pending_payment" && !rental.depositPaid && !!rental.reserveFeeAmount && rental.reservedUntil && (
                <HoldNotice rental={rental} until={rental.reservedUntil} serverNow={rental.serverNow} className="mb-6"
                  onEnd={() => queryClient.invalidateQueries({ queryKey: ["/api/rentals", rentalId, "payment-status"] })} />
              )}
              {canReserve({ ...rental, reservePaidAt: rental.reservePaidAt ? new Date(rental.reservePaidAt) : null }) && <ChooseWay rental={rental} way={way} onChange={choose} disabled={preparing || (agreed && !intentData)} />}
              {!intentData ? (
                <PreConsentForm terms={terms} total={way === "reserve" ? RESERVE_FEE_CENTS : firstPaymentDueCents(rental)} preparing={agreed} />
              ) : (
                <Elements
                  key={intentData.clientSecret}
                  stripe={stripePromise}
                  options={{
                    clientSecret: intentData.clientSecret,
                    appearance: STRIPE_APPEARANCE,
                  }}
                >
                  <CheckoutForm rentalId={rentalId!} terms={terms} amount={intentData.amount} agreed={agreed} onDone={handleDone} />
                </Elements>
              )}
            </>
          )}
        </>
      )}
    </PageShell>
  );
}
