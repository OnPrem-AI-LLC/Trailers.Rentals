import { useState, useEffect, useRef } from "react";
import { useParams, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import Header from "@/components/header";
import Footer from "@/components/footer";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import { ShieldCheck, Lock, ChevronLeft, CheckCircle, Truck, AlertTriangle } from "lucide-react";
import { loadStripe } from "@stripe/stripe-js";
import {
  Elements,
  PaymentElement,
  useStripe,
  useElements,
} from "@stripe/react-stripe-js";
import { RENEWAL_TERMS_VERSION, renewalTerms } from "@shared/renewal";
import { firstPaymentCents, formatCents, type PricedRental } from "@shared/pricing";
import FirstPaymentLines from "@/components/first-payment-lines";

// ── Types ────────────────────────────────────────────────────────────────────

// What the server says the renter is paying. monthlyRate and
// servicePlanMonthly are the figures `amount` was computed from.
interface IntentData {
  clientSecret: string;
  amount: number;
  monthlyRate: number;
  servicePlanMonthly: number;
}

// GET /api/rentals/:id/payment-status
interface PaymentStatus {
  trailerLabel: string;
  engineHoursIncluded: boolean;
  status: string;
  depositPaid: boolean;
  monthlyRate: number;
  servicePlanMonthly: number;
}

// The payment went through on an earlier visit; nothing is left to pay.
interface AlreadyPaid {
  alreadyPaid: true;
  outcome: string;
}

const ACCEPTED_OUTCOMES = ["activated", "recorded", "already_paid"];

type PaymentResult = "active" | "activating" | "processing" | "refund";

// ── Shared pieces of the checkout layout ────────────────────────────────────

// The first payment is what enrols the renter in automatic monthly billing
// (the server starts the subscription when it settles), so the
// renewal terms and the consent checkbox sit directly above the Pay button,
// at normal size and colour, and the button stays disabled until ticked.
function RenewalConsentBox({
  monthlyRate,
  servicePlanMonthly = 0,
  agreed,
  onAgreedChange,
}: {
  monthlyRate: number;
  servicePlanMonthly?: number;
  agreed: boolean;
  onAgreedChange: (agreed: boolean) => void;
}) {
  const checkboxId = "deposit-renewal-consent";
  return (
    <div className="border border-border rounded-xl p-4 space-y-3 text-sm text-foreground">
      <p className="leading-relaxed">
        <span className="font-bold">Automatic monthly billing.</span> {renewalTerms(monthlyRate, servicePlanMonthly)}
      </p>
      <div className="flex items-start gap-2.5">
        <Checkbox
          id={checkboxId}
          checked={agreed}
          onCheckedChange={v => onAgreedChange(v === true)}
          className="mt-0.5"
        />
        <label htmlFor={checkboxId} className="leading-snug cursor-pointer">
          I agree to these automatic renewal terms
        </label>
      </div>
    </div>
  );
}

function PaymentSummary({ rental, hoursIncluded }: { rental: PricedRental; hoursIncluded: boolean }) {
  return (
    <div className="bg-secondary/40 border border-border rounded-xl p-4 space-y-3">
      <FirstPaymentLines rental={rental} totalLabel="Total due today" />
      <p className="text-xs text-muted-foreground">
        Only the security deposit is refundable, on return of the trailer in satisfactory condition. No mileage fees.{hoursIncluded ? " Reefer engine hours are included." : ""}
      </p>
    </div>
  );
}

function PayButton({ total, disabled, processing }: { total: number; disabled: boolean; processing?: boolean }) {
  return (
    <Button
      type="submit"
      size="lg"
      className="w-full bg-primary hover:bg-primary/90 text-white font-bold gap-2"
      disabled={disabled}
    >
      <Lock className="w-4 h-4" />
      {processing ? "Processing payment…" : `Pay ${formatCents(total)} securely`}
    </Button>
  );
}

function TrustLine() {
  return (
    <div className="flex items-center justify-center gap-4 text-xs text-muted-foreground">
      <span className="flex items-center gap-1"><ShieldCheck className="w-3 h-3" /> SSL encrypted</span>
      <span>·</span>
      <span>Powered by Stripe</span>
      <span>·</span>
      <span className="flex items-center gap-1"><Lock className="w-3 h-3" /> PCI compliant</span>
    </div>
  );
}

// ── Pre-consent layout ──────────────────────────────────────────────────────

// The PaymentIntent cannot be created until the renter has agreed to the
// renewal terms, and Stripe's PaymentElement cannot mount without one, so
// until then the same layout is shown with the card slot explained and the
// Pay button disabled.
function PreConsentForm({
  hoursIncluded,
  monthlyRate,
  servicePlanMonthly,
  agreed,
  onAgreedChange,
  preparing,
}: {
  hoursIncluded: boolean;
  monthlyRate: number;
  servicePlanMonthly: number;
  agreed: boolean;
  onAgreedChange: (agreed: boolean) => void;
  preparing: boolean;
}) {
  const priced = { monthlyRate, servicePlanMonthly };
  return (
    <form onSubmit={e => e.preventDefault()} className="space-y-6">
      <PaymentSummary rental={priced} hoursIncluded={hoursIncluded} />

      <div className="bg-background border border-border rounded-xl p-4">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Card Details</p>
        {preparing ? (
          <Skeleton className="h-24 rounded-lg" />
        ) : (
          <p className="text-sm text-muted-foreground">
            Card details load after you agree to the automatic renewal terms below.
          </p>
        )}
      </div>

      <RenewalConsentBox monthlyRate={monthlyRate} servicePlanMonthly={servicePlanMonthly} agreed={agreed} onAgreedChange={onAgreedChange} />

      <PayButton total={firstPaymentCents(priced)} disabled />
      <TrustLine />
    </form>
  );
}

// ── Stripe checkout form ────────────────────────────────────────────────────

function CheckoutForm({
  rentalId,
  hoursIncluded,
  intentData,
  agreed,
  onAgreedChange,
  onDone,
}: {
  rentalId: string;
  hoursIncluded: boolean;
  intentData: IntentData;
  agreed: boolean;
  onAgreedChange: (agreed: boolean) => void;
  onDone: (result: PaymentResult) => void;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [isProcessing, setIsProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements || !agreed) return;
    setIsProcessing(true);
    setErrorMsg(null);

    // Confirm the payment using Stripe.js
    const { error, paymentIntent } = await stripe.confirmPayment({
      elements,
      confirmParams: { return_url: `${window.location.origin}/dashboard?payment=success&rentalId=${encodeURIComponent(rentalId)}` },
      redirect: "if_required",
    });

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
        const { success } = await res.json() as { success: boolean };
        onDone(success ? "active" : "refund");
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

  const { monthlyRate, servicePlanMonthly } = intentData;

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <PaymentSummary rental={intentData} hoursIncluded={hoursIncluded} />

      {/* Stripe card element */}
      <div className="bg-background border border-border rounded-xl p-4">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-3">Card Details</p>
        <PaymentElement
          options={{
            layout: "tabs",
          }}
        />
      </div>

      {errorMsg && (
        <div className="flex items-start gap-2 p-3 bg-red-950/40 border border-red-900 rounded-lg text-sm text-red-300">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          {errorMsg}
        </div>
      )}

      <RenewalConsentBox monthlyRate={monthlyRate} servicePlanMonthly={servicePlanMonthly} agreed={agreed} onAgreedChange={onAgreedChange} />

      <PayButton
        total={intentData.amount}
        disabled={isProcessing || !stripe || !elements || !agreed}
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
  const [intentData, setIntentData] = useState<IntentData | null>(null);
  const [intentError, setIntentError] = useState<string | null>(null);
  const [result, setResult] = useState<PaymentResult | null>(null);
  // Consent to the automatic renewal terms. Lives here because it gates the
  // PaymentIntent request and is also the Pay button's enable condition.
  const [agreed, setAgreed] = useState(false);
  // One create-deposit-intent request at a time: tick / untick / tick before
  // the first response would otherwise create a second PaymentIntent.
  const creatingIntent = useRef(false);

  // Redirect if not authenticated
  useEffect(() => {
    if (authLoading) return;
    if (!user) navigate(loginPath());
    else if (user.role === "admin") navigate("/admin");
  }, [user, authLoading, navigate]);

  // Load Stripe publishable key
  const { data: configData } = useQuery<{ publishableKey: string }>({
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
      setStripePromise(loadStripe(configData.publishableKey));
    }
  }, [configData]);

  // Create PaymentIntent once the renter has agreed to the renewal terms
  // (only once — guard prevents duplicate creation if rental data re-fetches
  // or the checkbox is toggled). The consent and terms version travel with
  // the request so the server records them before the intent exists.
  useEffect(() => {
    if (!stripePromise || !rentalId || !user) return;
    if (intentData) return; // already have a live PaymentIntent, don't create another
    if (rental && rental.depositPaid) {
      setResult("active");
      return;
    }
    if (rental && rental.status !== "pending_payment") {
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
    (async () => {
      try {
        const res = await apiRequest("POST", "/api/stripe/create-deposit-intent", {
          rentalId,
          renewalConsent: true,
          renewalTermsVersion: RENEWAL_TERMS_VERSION,
        });
        const data = await res.json() as IntentData | AlreadyPaid;
        if ("alreadyPaid" in data) handleDone(ACCEPTED_OUTCOMES.includes(data.outcome) ? "active" : "refund");
        else setIntentData(data);
      } catch (err) {
        // apiRequest throws on every non-2xx; the server's own message
        // ("Renewal terms changed; reload and review them", "Deposit already
        // paid", ...) is what the renter needs to see.
        setIntentError(serverMessage(err, "Failed to initialize payment. Please refresh the page."));
      } finally {
        creatingIntent.current = false;
      }
    })();
  }, [stripePromise, rentalId, user, rental, intentData, agreed]);

  function handleDone(outcome: PaymentResult) {
    setResult(outcome);
    // The dashboard caches under this key with staleTime Infinity; without the
    // invalidation it would still ask for the first payment after paying.
    queryClient.invalidateQueries({ queryKey: ["/api/dashboard"] });
    queryClient.invalidateQueries({ queryKey: ["/api/rentals"] });
  }

  const RESULT_COPY: Record<PaymentResult, { title: string; body: string }> = {
    active: { title: "Payment received", body: "We received your first payment and your rental is now active. A confirmation email is on its way." },
    activating: { title: "Payment received", body: "We received your first payment. Your rental will show as active shortly. Please do not pay again; contact us if it has not changed within an hour." },
    processing: { title: "Payment processing", body: "Your bank is still processing this payment. We will email you when it clears. Please do not pay again." },
    refund: { title: "Payment received, rental not active", body: "This rental can no longer take a payment. Our team has been alerted and will contact you about a refund." },
  };

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  const monthlyRate = rental?.monthlyRate ?? 0;
  const servicePlanMonthly = rental?.servicePlanMonthly ?? 0;

  return (
    <div className="min-h-screen flex flex-col bg-background">
      <Header />
      <div className="max-w-lg mx-auto w-full px-4 py-12">
        {/* Back link */}
        <button
          className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground mb-6"
          onClick={() => navigate("/dashboard")}
        >
          <ChevronLeft className="w-4 h-4" /> Back to dashboard
        </button>

        {/* Success state */}
        {result ? (
          <div className="text-center py-12">
            {result === "refund"
              ? <AlertTriangle className="w-16 h-16 text-yellow-400 mx-auto mb-4" />
              : <CheckCircle className="w-16 h-16 text-green-400 mx-auto mb-4" />}
            <h1 className="text-2xl font-black mb-2">{RESULT_COPY[result].title}</h1>
            <p className="text-muted-foreground mb-6">{RESULT_COPY[result].body}</p>
            <Button
              className="bg-primary hover:bg-primary/90 text-white"
              onClick={() => navigate("/dashboard")}
            >
              Go to Dashboard
            </Button>
          </div>
        ) : (
          <>
            {/* Header */}
            <div className="mb-8">
              <div className="flex items-center gap-2 mb-2">
                <Truck className="w-5 h-5 text-primary" />
                <span className="text-sm font-bold uppercase tracking-wider text-primary">First Payment</span>
              </div>
              <h1 className="text-3xl font-black tracking-tight">
                {rental?.trailerLabel ?? "Trailer Rental"}
              </h1>
              <p className="text-muted-foreground text-sm mt-1">
                First month's rent and a refundable deposit, due before pickup
              </p>
            </div>

            {/* Trust badges */}
            <div className="flex gap-3 mb-6">
              {[
                { icon: ShieldCheck, text: "No mileage fees" },
                { icon: Lock, text: "Secure payment" },
                { icon: CheckCircle, text: "Refundable one-month deposit" },
              ].map(({ icon: Icon, text }) => (
                <div key={text} className="flex items-center gap-1.5 text-xs text-muted-foreground bg-secondary/40 border border-border rounded-lg px-3 py-2">
                  <Icon className="w-3 h-3 text-primary flex-shrink-0" />
                  {text}
                </div>
              ))}
            </div>

            {/* Error state */}
            {intentError ? (
              <div className="bg-red-950/40 border border-red-900 rounded-xl p-6 text-center">
                <AlertTriangle className="w-8 h-8 text-red-400 mx-auto mb-3" />
                <p className="text-red-300 font-medium">{intentError}</p>
                <Button
                  variant="outline"
                  className="mt-4"
                  onClick={() => navigate("/dashboard")}
                >
                  Return to Dashboard
                </Button>
              </div>
            ) : !stripePromise || !rental ? (
              <div className="space-y-4">
                <Skeleton className="h-24 rounded-xl" />
                <Skeleton className="h-32 rounded-xl" />
                <Skeleton className="h-12 rounded-xl" />
              </div>
            ) : !intentData ? (
              <PreConsentForm
                hoursIncluded={rental.engineHoursIncluded}
                monthlyRate={monthlyRate}
                servicePlanMonthly={servicePlanMonthly}
                agreed={agreed}
                onAgreedChange={setAgreed}
                preparing={agreed}
              />
            ) : (
              <Elements
                stripe={stripePromise}
                options={{
                  clientSecret: intentData.clientSecret,
                  appearance: {
                    theme: "night",
                    variables: {
                      colorPrimary: "#e63946",
                      colorBackground: "#0f0608",
                      colorText: "#f8fafc",
                      colorDanger: "#ef4444",
                      fontFamily: "system-ui, sans-serif",
                      borderRadius: "8px",
                    },
                  },
                }}
              >
                <CheckoutForm
                  rentalId={rentalId!}
                  hoursIncluded={rental.engineHoursIncluded}
                  intentData={intentData}
                  agreed={agreed}
                  onAgreedChange={setAgreed}
                  onDone={handleDone}
                />
              </Elements>
            )}
          </>
        )}
      </div>
      <Footer />
    </div>
  );
}
