import { useState, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Form, FormField, FormItem, FormLabel, FormControl, FormMessage } from "@/components/ui/form";
import Header from "@/components/header";
import Footer from "@/components/footer";
import TrailerCard from "@/components/trailer-card";
import TrailerQuickView from "@/components/trailer-quick-view";
import { ArrowDown, ArrowRight, Zap, DollarSign, Truck, Star, Send, CheckCircle2, Clock, Mail, MapPin, Filter, Check, X, Wrench, Snowflake, CalendarDays } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { formatTypeLabel, formatPrice } from "@/lib/trailer-utils";
import type { PublicTrailer, Testimonial } from "@shared/schema";
import { COMPANY, YARD } from "@shared/constants";
import { FAQ } from "@shared/faq";
import { SERVICE_PLAN, REEFER_UNIT, REEFER_UNIT_NOTE, RATE_INCLUDES, NEVER_BILLED, formatCents, listedRates, renterPays, servicePlanSummary } from "@shared/pricing";
import type { ListedRate } from "@shared/pricing";
import { LANDING_LIST, MARKET, SERVICE_AREA, homeTitle } from "@shared/seo";
import { usePageTitle } from "@/hooks/use-page-title";

// The hero pills. The rates come from live inventory, so the numbers can never go stale.
const PRICE_PILL = {
  reefer: { icon: DollarSign, detail: "Flat, engine hours included" },
  dry_van: { icon: Truck, detail: "Flat, unlimited miles" },
} as const;

function valueProps(rates: ListedRate[]) {
  const prices = rates.length
    ? rates.map((r) => ({ icon: PRICE_PILL[r.type].icon, label: `${r.plural} ${formatPrice(r.cents)}/mo`, detail: PRICE_PILL[r.type].detail }))
    : [{ icon: DollarSign, label: "One flat rate per trailer", detail: "Reefer engine hours included" }];
  return [
    ...prices,
    // With both rates on show, unlimited miles is already said under the dry van.
    ...(prices.length < 2 ? [{ icon: Zap, label: "No mileage fees", detail: "Unlimited miles" }] : []),
    { icon: CalendarDays, label: "Month to month", detail: "No long lease, no fleet minimum" },
    { icon: Snowflake, label: REEFER_UNIT, detail: "On every reefer" },
  ];
}

const contactSchema = z.object({
  name: z.string().min(2, "Name required"),
  email: z.string().email("Valid email required"),
  phone: z.string().optional(),
  subject: z.string().min(2, "Subject required"),
  message: z.string().min(10, "Please include a message (at least 10 characters)"),
});
type ContactForm = z.infer<typeof contactSchema>;

function StarRating({ rating = 5 }: { rating?: number | null }) {
  return (
    <div className="flex gap-0.5">
      {Array.from({ length: 5 }).map((_, i) => (
        <Star
          key={i}
          className={`w-3.5 h-3.5 ${i < (rating ?? 5) ? "fill-primary text-primary" : "fill-muted text-muted"}`}
        />
      ))}
    </div>
  );
}

export default function Home() {
  const { toast } = useToast();
  const [contactSent, setContactSent] = useState(false);
  const [filterType, setFilterType] = useState("all");
  const [filterLocation, setFilterLocation] = useState("all");
  const [quickView, setQuickView] = useState<PublicTrailer | null>(null);

  const { data: trailers = [], isLoading } = useQuery<PublicTrailer[]>({
    queryKey: ["/api/trailers"],
    queryFn: async () => {
      const res = await fetch("/api/trailers");
      if (!res.ok) throw new Error("Failed to load trailers");
      return res.json();
    },
  });

  const { data: testimonials = [] } = useQuery<Testimonial[]>({
    queryKey: ["/api/testimonials"],
    queryFn: async () => {
      const res = await fetch("/api/testimonials");
      if (!res.ok) return [];
      return res.json();
    },
  });

  // The public API only returns available units; the filter is belt and braces.
  const allAvailable = useMemo(() => trailers.filter((t) => t.status === "available"), [trailers]);

  // The rate per trailer type, when every listed unit of that type shares one;
  // empty while nothing is listed, and the headline copy goes generic.
  const rates = useMemo(() => listedRates(allAvailable), [allAvailable]);
  usePageTitle(homeTitle(rates));

  // Filter options come from what is actually listed, so a type with no units
  // (or a single location) never shows up as a dead choice.
  const types = useMemo(
    () => Array.from(new Set(allAvailable.map((t) => t.type))).sort(),
    [allAvailable],
  );

  const locations = useMemo(() => {
    const locs = allAvailable.map((t) => t.location).filter((l): l is string => !!l);
    return Array.from(new Set(locs)).sort();
  }, [allAvailable]);

  const available = useMemo(() => {
    return allAvailable.filter((t) => {
      if (filterType !== "all" && t.type !== filterType) return false;
      if (filterLocation !== "all" && t.location !== filterLocation) return false;
      return true;
    });
  }, [allAvailable, filterType, filterLocation]);

  const form = useForm<ContactForm>({
    resolver: zodResolver(contactSchema),
    defaultValues: { name: "", email: "", phone: "", subject: "", message: "" },
  });

  const contactMut = useMutation({
    mutationFn: (data: ContactForm) => apiRequest("POST", "/api/contact", data),
    onSuccess: () => {
      setContactSent(true);
      form.reset();
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to send message. Please try again.", variant: "destructive" });
    },
  });

  return (
    <div className="min-h-screen flex flex-col bg-background">
      <Header />

      {/* ── Hero ──────────────────────────────────────────────────── */}
      <section className="relative px-4 sm:px-6 lg:px-8 pt-16 pb-20 overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "radial-gradient(ellipse 80% 60% at 50% -10%, hsl(352 65% 20% / 0.35), transparent)",
          }}
        />

        <div className="max-w-7xl mx-auto relative">
          <div className="flex items-center gap-2 mb-6">
            <div className="w-8 h-px bg-primary" />
            <span className="text-xs font-bold uppercase tracking-[0.25em] text-primary">
              Reefer &amp; dry van trailer rentals · {MARKET.cityState}
            </span>
          </div>

          <h1 className="text-5xl sm:text-6xl lg:text-7xl font-black leading-none tracking-tight mb-6 max-w-3xl">
            Rent a reefer or dry van.{" "}
            <span className="text-primary">No BS.</span>
          </h1>

          <p className="text-lg text-muted-foreground max-w-xl mb-10 leading-relaxed">
            Reefer trailer and dry van rentals from our yard in Inwood, WV, just off I-81 south of Martinsburg.
            Flat monthly rate, reefer engine hours included, unlimited miles. The price on the listing is the price on the invoice.
          </p>

          <div className="flex flex-wrap gap-3 mb-10">
            {valueProps(rates).map(({ icon: Icon, label, detail }) => (
              <div key={label} className="value-pill gap-3">
                <div className="w-7 h-7 rounded-full bg-primary/15 flex items-center justify-center flex-shrink-0">
                  <Icon className="w-3.5 h-3.5 text-primary" />
                </div>
                <div>
                  <div className="font-bold text-foreground text-xs">{label}</div>
                  <div className="text-[11px] text-muted-foreground">{detail}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <a href="#trailers">
              <Button size="lg" className="bg-primary hover:bg-primary/90 text-white font-bold gap-2 h-12 px-8">
                <Truck className="w-5 h-5" />
                Browse Available Trailers
              </Button>
            </a>
            <a href="#trailers" className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors">
              <ArrowDown className="w-4 h-4" />
              {available.length > 0 ? `${available.length} unit${available.length !== 1 ? "s" : ""} available now` : "See availability"}
            </a>
          </div>
        </div>
      </section>

      <div className="h-px bg-border mx-4 sm:mx-8 lg:mx-16" />

      {/* ── Trailer Inventory ─────────────────────────────────────── */}
      <section id="trailers" className="py-16 px-4 sm:px-6 lg:px-8 flex-1">
        <div className="max-w-7xl mx-auto">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
            <div>
              <h2 className="text-3xl font-black tracking-tight">Available Now</h2>
              <p className="text-muted-foreground text-sm mt-1">
                Ready to rent — apply online and get on the road fast
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {(types.length > 1 || locations.length > 1) && (
                <span className="text-xs text-muted-foreground mr-1">
                  <Filter className="w-3 h-3 inline mr-1" />
                  Filter:
                </span>
              )}
              {types.length > 1 && (
                <Select value={filterType} onValueChange={setFilterType}>
                  <SelectTrigger className="h-8 w-36 text-xs">
                    <SelectValue placeholder="All types" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All types</SelectItem>
                    {types.map((t) => (
                      <SelectItem key={t} value={t}>{formatTypeLabel(t)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {locations.length > 1 && (
                <Select value={filterLocation} onValueChange={setFilterLocation}>
                  <SelectTrigger className="h-8 w-44 text-xs">
                    <SelectValue placeholder="All locations" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All locations</SelectItem>
                    {locations.map((loc) => (
                      <SelectItem key={loc} value={loc}>{loc}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {allAvailable.length > 0 && (
                <span className="text-xs text-muted-foreground">
                  {available.length} of {allAvailable.length} unit{allAvailable.length !== 1 ? "s" : ""}
                </span>
              )}
            </div>
          </div>

          {isLoading ? (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {[1, 2, 3].map((i) => (
                <div key={i} className="bg-card border border-border rounded-xl overflow-hidden">
                  <Skeleton className="h-48 w-full rounded-none" />
                  <div className="p-5 space-y-3">
                    <Skeleton className="h-5 w-2/3" />
                    <Skeleton className="h-4 w-1/2" />
                    <Skeleton className="h-8 w-full" />
                  </div>
                </div>
              ))}
            </div>
          ) : available.length === 0 ? (
            <div className="text-center py-20 border border-dashed border-border rounded-xl">
              <Truck className="w-12 h-12 text-muted-foreground/30 mx-auto mb-4" />
              <h3 className="text-lg font-semibold text-muted-foreground mb-1">
                {filterType !== "all" || filterLocation !== "all"
                  ? "No trailers match your filters"
                  : "No trailers available right now"}
              </h3>
              <p className="text-sm text-muted-foreground/70 mb-6">
                {filterType !== "all" || filterLocation !== "all"
                  ? "Try changing your filter selections."
                  : "Check back soon or reach out to discuss your needs."}
              </p>
              {filterType !== "all" || filterLocation !== "all" ? (
                <Button variant="outline" size="sm" onClick={() => { setFilterType("all"); setFilterLocation("all"); }}>
                  Clear Filters
                </Button>
              ) : (
                <a href="#contact">
                  <Button variant="outline" size="sm">Contact Us</Button>
                </a>
              )}
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {available.map((trailer) => (
                <TrailerCard key={trailer.id} trailer={trailer} onQuickView={setQuickView} />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* ── The whole bill ───────────────────────────────────────── */}
      <section id="pricing" className="border-t border-border py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto">
          <div className="mb-10 max-w-2xl">
            <div className="flex items-center gap-2 mb-3">
              <div className="w-6 h-px bg-primary" />
              <span className="text-xs font-bold uppercase tracking-[0.2em] text-primary">Pricing</span>
            </div>
            <h2 className="text-3xl font-black tracking-tight mb-3">
              {rates.length
                ? `${rates.map((r, i) => `${r.plural} ${formatPrice(r.cents)}${i === 0 ? " a month" : ""}.`).join(" ")} That's the whole bill.`
                : "One flat rate per trailer. That's the whole bill."}
            </h2>
            <p className="text-muted-foreground leading-relaxed">
              Trailer leases have a habit of billing the rent, then metering the rest: miles, reefer hours, fees.
              Ours doesn't. The price on the listing is the price on the invoice.
            </p>
            <div className="flex flex-wrap gap-5 mt-4">
              {LANDING_LIST.map((l) => (
                <Link key={l.path} href={l.path} className="inline-flex items-center gap-1.5 text-sm font-bold text-primary hover:underline">
                  {l.cta} <ArrowRight className="w-4 h-4" />
                </Link>
              ))}
            </div>
          </div>

          <div className="grid lg:grid-cols-3 gap-6">
            <div className="bg-card border border-border rounded-xl p-6">
              <h3 className="font-bold mb-4 flex items-center gap-2">
                <Check className="w-4 h-4 text-primary" /> Included in the rate
              </h3>
              <ul className="space-y-2.5">
                {RATE_INCLUDES.map((line) => (
                  <li key={line} className="flex items-start gap-2.5 text-sm">
                    <Check className="w-4 h-4 text-primary mt-0.5 flex-shrink-0" />
                    {line}
                  </li>
                ))}
              </ul>
            </div>

            <div className="bg-card border border-border rounded-xl p-6">
              <h3 className="font-bold mb-4 flex items-center gap-2">
                <X className="w-4 h-4 text-primary" /> Never on your invoice
              </h3>
              <ul className="space-y-2.5">
                {NEVER_BILLED.map((line) => (
                  <li key={line} className="flex items-start gap-2.5 text-sm">
                    <X className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                    {line}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground mt-5 leading-relaxed border-t border-border pt-4">
                <span className="font-semibold text-foreground">What you still pay:</span> {renterPays()}
              </p>
            </div>

            <div className="bg-card border border-primary/50 rounded-xl p-6 relative">
              <span className="absolute top-4 right-4 text-[10px] font-bold uppercase tracking-[0.2em] text-primary">Optional</span>
              <h3 className="font-bold mb-1 flex items-center gap-2">
                <Wrench className="w-4 h-4 text-primary" /> {SERVICE_PLAN.name}
              </h3>
              <div className="flex items-baseline gap-1 mb-3">
                <span className="text-3xl font-black">{formatCents(SERVICE_PLAN.monthlyCents)}</span>
                <span className="text-muted-foreground text-sm">/month</span>
              </div>
              <p className="text-sm text-foreground mb-3">{servicePlanSummary()}</p>
              <p className="text-sm text-muted-foreground leading-relaxed mb-4">
                Tires and brakes are the two biggest surprise bills on a trailer. For {formatCents(SERVICE_PLAN.monthlyCents)} a month they stop being surprises.
              </p>
              <ul className="space-y-1.5 mb-4">
                {SERVICE_PLAN.covers.map((item) => (
                  <li key={item} className="flex items-center gap-2 text-sm">
                    <CheckCircle2 className="w-3.5 h-3.5 text-primary flex-shrink-0" />
                    {item}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {SERVICE_PLAN.scope} Add it when you apply; it's billed with your rent.
              </p>
            </div>
          </div>

          <div className="mt-6 bg-card border border-border rounded-xl p-6 flex flex-col sm:flex-row sm:items-center gap-4">
            <div className="w-10 h-10 rounded-lg bg-primary/15 flex items-center justify-center flex-shrink-0">
              <Snowflake className="w-5 h-5 text-primary" />
            </div>
            <div>
              <h3 className="font-bold">{REEFER_UNIT} on every reefer</h3>
              <p className="text-sm text-muted-foreground">
                {REEFER_UNIT_NOTE} The hours are included, so run it the way the load needs.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ── How It Works ─────────────────────────────────────────── */}
      <section className="border-t border-border py-16 px-4 sm:px-6 lg:px-8 bg-card">
        <div className="max-w-7xl mx-auto">
          <h2 className="text-2xl font-black tracking-tight mb-10">How it works</h2>
          <div className="grid sm:grid-cols-3 gap-8">
            {[
              {
                step: "01",
                title: "Pick your trailer",
                detail: "Browse available inventory above. Select the unit that fits your operation.",
              },
              {
                step: "02",
                title: "Submit an application",
                detail: "Fill out a quick form. We'll review your MC/DOT and get back to you fast.",
              },
              {
                step: "03",
                title: "Sign & get rolling",
                detail: "Sign the agreement and make your first payment online, then pick up your trailer at our yard.",
              },
            ].map(({ step, title, detail }) => (
              <div key={step} className="flex gap-4">
                <div className="text-4xl font-black text-primary/20 leading-none select-none">{step}</div>
                <div>
                  <h3 className="font-bold text-foreground mb-1.5">{title}</h3>
                  <p className="text-sm text-muted-foreground leading-relaxed">{detail}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Areas served ─────────────────────────────────────────── */}
      <section id="areas" className="border-t border-border py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto grid lg:grid-cols-2 gap-10 items-start">
          <div>
            <div className="flex items-center gap-2 mb-3">
              <div className="w-6 h-px bg-primary" />
              <span className="text-xs font-bold uppercase tracking-[0.2em] text-primary">Areas served</span>
            </div>
            <h2 className="text-2xl font-black tracking-tight mb-3">Trailer rentals for the I-81 corridor</h2>
            <p className="text-muted-foreground leading-relaxed mb-6">{SERVICE_AREA.summary}</p>
            <div className="flex flex-wrap gap-5">
              {LANDING_LIST.map((l) => (
                <Link key={l.path} href={l.path} className="inline-flex items-center gap-1.5 text-sm font-bold text-primary hover:underline">
                  {l.cta} <ArrowRight className="w-4 h-4" />
                </Link>
              ))}
            </div>
          </div>
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-3">Carriers drive in from</h3>
            <ul className="flex flex-wrap gap-2">
              {SERVICE_AREA.towns.map((t) => (
                <li key={`${t.name}-${t.state}`} className="inline-flex items-center gap-1.5 text-sm bg-card border border-border rounded-full px-3 py-1.5">
                  <MapPin className="w-3.5 h-3.5 text-primary" /> {t.name}, {t.state}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground mt-4">
              Serving carriers across {SERVICE_AREA.states.map((s) => s.name).join(", ")}. Unlimited miles once you're on the road.
            </p>
          </div>
        </div>
      </section>

      {/* ── FAQ (the server emits this same list as FAQPage JSON-LD) ── */}
      <section id="faq" className="border-t border-border py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto">
          <h2 className="text-2xl font-black tracking-tight mb-10">Frequently asked questions</h2>
          <dl className="grid md:grid-cols-2 gap-x-12 gap-y-8">
            {FAQ.map(({ id, q, a }) => (
              <div key={id}>
                <dt className="font-bold text-foreground mb-1.5">{q}</dt>
                <dd className="text-sm text-muted-foreground leading-relaxed">{a}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* ── Testimonials ─────────────────────────────────────────── */}
      {testimonials.length > 0 && (
        <section className="border-t border-border py-16 px-4 sm:px-6 lg:px-8">
          <div className="max-w-7xl mx-auto">
            <div className="mb-10">
              <div className="flex items-center gap-2 mb-3">
                <div className="w-6 h-px bg-primary" />
                <span className="text-xs font-bold uppercase tracking-[0.2em] text-primary">What carriers say</span>
              </div>
              <h2 className="text-2xl font-black tracking-tight">Trusted by operators</h2>
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {testimonials.map((t) => (
                <div key={t.id} className="bg-card border border-border rounded-xl p-6 flex flex-col gap-4">
                  <StarRating rating={t.rating} />
                  <blockquote className="text-sm text-foreground leading-relaxed flex-1">
                    &ldquo;{t.quote}&rdquo;
                  </blockquote>
                  <div className="pt-2 border-t border-border">
                    <p className="font-bold text-sm">{t.customerName}</p>
                    {t.companyName && (
                      <p className="text-xs text-muted-foreground">{t.companyName}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ── Contact ──────────────────────────────────────────────── */}
      <section id="contact" className="border-t border-border py-16 px-4 sm:px-6 lg:px-8 bg-card">
        <div className="max-w-7xl mx-auto">
          <div className="grid lg:grid-cols-2 gap-12">
            {/* Left: info */}
            <div>
              <div className="flex items-center gap-2 mb-4">
                <div className="w-6 h-px bg-primary" />
                <span className="text-xs font-bold uppercase tracking-[0.2em] text-primary">Get in touch</span>
              </div>
              <h2 className="text-3xl font-black tracking-tight mb-4">
                Questions? We'll get back to you fast.
              </h2>
              <p className="text-muted-foreground text-sm leading-relaxed mb-8">
                Not sure what trailer fits your operation? Want to know more about our rates or availability?
                Drop us a message and we'll respond within one business day.
              </p>
              <div className="space-y-4">
                <div className="flex items-center gap-3 text-sm">
                  <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                    <Mail className="w-4 h-4 text-primary" />
                  </div>
                  <a href={`mailto:${COMPANY.email}`} className="hover:text-primary transition-colors">
                    {COMPANY.email}
                  </a>
                </div>
                {/* Phone line goes here once the business number is confirmed (COMPANY.phone). */}
                <div className="flex items-center gap-3 text-sm">
                  <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                    <Clock className="w-4 h-4 text-primary" />
                  </div>
                  <span className="text-muted-foreground">{COMPANY.hours}</span>
                </div>
                <div className="flex items-center gap-3 text-sm">
                  <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center flex-shrink-0">
                    <MapPin className="w-4 h-4 text-primary" />
                  </div>
                  <span className="text-muted-foreground">{YARD.fullAddress}, {YARD.landmark}</span>
                </div>
              </div>
            </div>

            {/* Right: form */}
            <div className="bg-background border border-border rounded-xl p-6">
              {contactSent ? (
                <div className="flex flex-col items-center justify-center py-10 text-center gap-3">
                  <CheckCircle2 className="w-12 h-12 text-primary" />
                  <h3 className="text-lg font-bold">Message sent!</h3>
                  <p className="text-sm text-muted-foreground">
                    We'll get back to you within one business day.
                  </p>
                  <Button variant="outline" size="sm" onClick={() => setContactSent(false)} className="mt-2">
                    Send another message
                  </Button>
                </div>
              ) : (
                <Form {...form}>
                  <form onSubmit={form.handleSubmit((d) => contactMut.mutate(d))} className="space-y-4">
                    <div className="grid sm:grid-cols-2 gap-4">
                      <FormField
                        control={form.control}
                        name="name"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs">Full Name</FormLabel>
                            <FormControl>
                              <Input placeholder="John Smith" {...field} />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="email"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs">Email</FormLabel>
                            <FormControl>
                              <Input placeholder="john@example.com" type="email" {...field} />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                    <div className="grid sm:grid-cols-2 gap-4">
                      <FormField
                        control={form.control}
                        name="phone"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs">Phone (optional)</FormLabel>
                            <FormControl>
                              <Input placeholder="(555) 000-0000" {...field} />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                      <FormField
                        control={form.control}
                        name="subject"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="text-xs">Subject</FormLabel>
                            <FormControl>
                              <Input placeholder="Trailer availability" {...field} />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                    <FormField
                      control={form.control}
                      name="message"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel className="text-xs">Message</FormLabel>
                          <FormControl>
                            <Textarea
                              placeholder="Tell us what you're looking for..."
                              rows={4}
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <Button
                      type="submit"
                      disabled={contactMut.isPending}
                      className="w-full bg-primary hover:bg-primary/90 text-white gap-2"
                    >
                      <Send className="w-4 h-4" />
                      {contactMut.isPending ? "Sending..." : "Send Message"}
                    </Button>
                  </form>
                </Form>
              )}
            </div>
          </div>
        </div>
      </section>

      <TrailerQuickView trailer={quickView} onClose={() => setQuickView(null)} />

      <Footer />
    </div>
  );
}
