import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import Header from "@/components/header";
import Footer from "@/components/footer";
import TrailerCard from "@/components/trailer-card";
import TrailerQuickView from "@/components/trailer-quick-view";
import { ArrowRight, Check, CheckCircle2, MapPin, Snowflake, Truck, Users, Wrench } from "lucide-react";
import type { PublicTrailer } from "@shared/schema";
import { COMPANY, YARD } from "@shared/constants";
import { faqById } from "@shared/faq";
import { LIST_PRICE_CENTS, RATE_INCLUDES, SERVICE_PLAN, formatCents, listedRates, renterPays } from "@shared/pricing";
import type { RentableType } from "@shared/pricing";
import { LANDINGS, LANDING_LIST, MARKET, SERVICE_AREA } from "@shared/seo";
import { usePageTitle } from "@/hooks/use-page-title";
import { formatPrice } from "@/lib/trailer-utils";

// One page per trailer type ("Rent a reefer trailer in Martinsburg, WV"). The
// copy lives in shared/seo.ts and the server pre-renders the same content for
// crawlers, so what Google indexes is what a person sees.
export default function LandingPage({ type }: { type: RentableType }) {
  const page = LANDINGS[type];
  const other = LANDING_LIST.find((l) => l.type !== type)!;
  usePageTitle(page.title);
  const [quickView, setQuickView] = useState<PublicTrailer | null>(null);

  const { data: trailers = [], isLoading } = useQuery<PublicTrailer[]>({
    queryKey: ["/api/trailers"],
    queryFn: async () => {
      const res = await fetch("/api/trailers");
      if (!res.ok) throw new Error("Failed to load trailers");
      return res.json();
    },
  });

  const units = useMemo(
    () => trailers.filter((t) => t.status === "available" && t.type === type),
    [trailers, type],
  );
  // The rate the listed units share; the list price while nothing is listed.
  const rate = useMemo(
    () => listedRates(units).find((r) => r.type === type)?.cents ?? LIST_PRICE_CENTS[type],
    [units, type],
  );
  // A dry van has no reefer, so the engine-hours line is not one of its inclusions.
  const includes = RATE_INCLUDES.filter((line) => type === "reefer" || !/reefer/i.test(line));
  const faq = faqById(page.faq);
  const Icon = type === "reefer" ? Snowflake : Truck;
  const Nouns = page.nouns.charAt(0).toUpperCase() + page.nouns.slice(1);

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground">
      <Header />

      {/* Hero */}
      <section className="relative px-4 sm:px-6 lg:px-8 pt-16 pb-14 overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{ background: "radial-gradient(ellipse 80% 60% at 50% -10%, hsl(352 65% 20% / 0.3), transparent)" }}
        />
        <div className="max-w-7xl mx-auto relative">
          <div className="flex items-center gap-2 mb-5">
            <div className="w-8 h-px bg-primary" />
            <span className="text-xs font-bold uppercase tracking-[0.25em] text-primary">
              {page.nav} · {MARKET.cityState} · off I-81
            </span>
          </div>
          <h1 className="text-4xl sm:text-5xl lg:text-6xl font-black leading-tight tracking-tight mb-5 max-w-3xl">
            {page.h1}
          </h1>
          <p className="text-lg text-muted-foreground max-w-2xl leading-relaxed mb-6">{page.lead}</p>
          <div className="flex items-baseline gap-2 mb-8">
            <span className="text-4xl font-black">{formatPrice(rate)}</span>
            <span className="text-muted-foreground">
              /month, flat. {type === "reefer" ? "Engine hours included." : "Unlimited miles."}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <a href="#units">
              <Button size="lg" className="bg-primary hover:bg-primary/90 text-white font-bold gap-2 h-12 px-8">
                <Icon className="w-5 h-5" />
                See available {page.nouns}
              </Button>
            </a>
            <Link href={other.path} className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors">
              {other.cta} instead <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </section>

      {/* Units of this type */}
      <section id="units" className="border-t border-border py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto">
          <div className="mb-8">
            <h2 className="text-3xl font-black tracking-tight">{Nouns} available now</h2>
            <p className="text-muted-foreground text-sm mt-1">
              Every unit below is on the lot and ready to rent. Apply online in about ten minutes.
            </p>
          </div>
          {isLoading ? (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-80 rounded-xl" />
              ))}
            </div>
          ) : units.length === 0 ? (
            <div className="bg-card border border-border rounded-xl p-8 text-center">
              <p className="font-bold mb-1">No {page.nouns} are listed right now.</p>
              <p className="text-sm text-muted-foreground">
                Email <a className="text-primary hover:underline" href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a> to ask
                about upcoming availability, or <Link href={other.path} className="text-primary hover:underline">{other.cta.toLowerCase()}</Link>.
              </p>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {units.map((t) => (
                <TrailerCard key={t.id} trailer={t} onQuickView={setQuickView} />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* What the rate includes, and the plan */}
      <section className="border-t border-border py-16 px-4 sm:px-6 lg:px-8 bg-card">
        <div className="max-w-7xl mx-auto">
          <div className="mb-10 max-w-2xl">
            <div className="flex items-center gap-2 mb-3">
              <div className="w-6 h-px bg-primary" />
              <span className="text-xs font-bold uppercase tracking-[0.2em] text-primary">Pricing</span>
            </div>
            <h2 className="text-3xl font-black tracking-tight mb-3">
              {formatPrice(rate)} a month. That's the whole bill.
            </h2>
            {page.body.map((p) => (
              <p key={p} className="text-muted-foreground leading-relaxed mb-3">{p}</p>
            ))}
          </div>

          <div className="grid lg:grid-cols-3 gap-6">
            <div className="bg-background border border-border rounded-xl p-6">
              <h3 className="font-bold mb-4 flex items-center gap-2">
                <Check className="w-4 h-4 text-primary" /> Included in the rate
              </h3>
              <ul className="space-y-2.5">
                {includes.map((line) => (
                  <li key={line} className="flex items-start gap-2.5 text-sm">
                    <Check className="w-4 h-4 text-primary mt-0.5 flex-shrink-0" />
                    {line}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground mt-5 leading-relaxed border-t border-border pt-4">
                <span className="font-semibold text-foreground">What you still pay:</span> {renterPays(type)}
              </p>
            </div>

            <div className="bg-background border border-border rounded-xl p-6">
              <h3 className="font-bold mb-4 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-primary" /> On the lot
              </h3>
              <ul className="space-y-2.5">
                {page.specs.map((s) => (
                  <li key={s} className="flex items-start gap-2.5 text-sm">
                    <CheckCircle2 className="w-4 h-4 text-primary mt-0.5 flex-shrink-0" />
                    {s}
                  </li>
                ))}
              </ul>
            </div>

            <div className="bg-background border border-primary/50 rounded-xl p-6 relative">
              <span className="absolute top-4 right-4 text-[10px] font-bold uppercase tracking-[0.2em] text-primary">Optional</span>
              <h3 className="font-bold mb-1 flex items-center gap-2">
                <Wrench className="w-4 h-4 text-primary" /> {SERVICE_PLAN.name}
              </h3>
              <div className="flex items-baseline gap-1 mb-3">
                <span className="text-3xl font-black">{formatCents(SERVICE_PLAN.monthlyCents)}</span>
                <span className="text-muted-foreground text-sm">/month</span>
              </div>
              <p className="text-sm text-muted-foreground leading-relaxed mb-3">{page.plan}</p>
              <p className="text-xs text-muted-foreground leading-relaxed">{SERVICE_PLAN.scope}</p>
            </div>
          </div>
        </div>
      </section>

      {/* Who rents, and where to pick up */}
      <section className="border-t border-border py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto grid lg:grid-cols-2 gap-10 items-start">
          <div>
            <h2 className="text-2xl font-black tracking-tight mb-5 flex items-center gap-2">
              <Users className="w-5 h-5 text-primary" /> Who rents {page.nouns} from us
            </h2>
            <ul className="space-y-3">
              {page.renters.map((r) => (
                <li key={r} className="flex items-start gap-3 text-sm">
                  <ArrowRight className="w-4 h-4 text-primary mt-0.5 flex-shrink-0" />
                  {r}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h2 className="text-2xl font-black tracking-tight mb-5 flex items-center gap-2">
              <MapPin className="w-5 h-5 text-primary" /> Pick up in {YARD.cityState}, off I-81
            </h2>
            <p className="text-sm text-muted-foreground leading-relaxed mb-5">{SERVICE_AREA.summary}</p>
            <ul className="flex flex-wrap gap-2">
              {SERVICE_AREA.towns.map((t) => (
                <li key={`${t.name}-${t.state}`} className="inline-flex items-center gap-1.5 text-sm bg-card border border-border rounded-full px-3 py-1.5">
                  <MapPin className="w-3.5 h-3.5 text-primary" /> {t.name}, {t.state}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* FAQ for this type (the server emits the same entries as FAQPage JSON-LD) */}
      <section className="border-t border-border py-16 px-4 sm:px-6 lg:px-8 bg-card">
        <div className="max-w-7xl mx-auto">
          <h2 className="text-2xl font-black tracking-tight mb-10">{Nouns}: frequently asked questions</h2>
          <dl className="grid md:grid-cols-2 gap-x-12 gap-y-8">
            {faq.map(({ id, q, a }) => (
              <div key={id}>
                <dt className="font-bold text-foreground mb-1.5">{q}</dt>
                <dd className="text-sm text-muted-foreground leading-relaxed">{a}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* Closing CTA */}
      <section className="border-t border-border py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-6">
          <div>
            <h2 className="text-2xl font-black tracking-tight mb-1">Ready to {page.cta.toLowerCase()}?</h2>
            <p className="text-sm text-muted-foreground">
              Pick a unit, apply online, sign and pay online, pick up at the yard. Most applications are answered within 24 hours.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <a href="#units">
              <Button className="bg-primary hover:bg-primary/90 text-white gap-2">
                <Icon className="w-4 h-4" /> See available {page.nouns}
              </Button>
            </a>
            <Link href={other.path}>
              <Button variant="outline" className="gap-2">
                {other.cta} <ArrowRight className="w-4 h-4" />
              </Button>
            </Link>
          </div>
        </div>
      </section>

      <Footer />
      <TrailerQuickView trailer={quickView} onClose={() => setQuickView(null)} />
    </div>
  );
}
