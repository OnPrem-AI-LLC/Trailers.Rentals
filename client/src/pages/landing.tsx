import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import Header from "@/components/header";
import Footer from "@/components/footer";
import SignHero, { heroUnitOf } from "@/components/sign-hero";
import TrailerGrid, { TrailerGridSkeleton } from "@/components/trailer-grid";
import TrailerQuickView from "@/components/trailer-quick-view";
import { Band, Panel, RentButton, SectionHeading } from "@/components/brand";
import type { PublicTrailer } from "@shared/schema";
import { COMPANY, YARD } from "@shared/constants";
import { faqById } from "@shared/faq";
import { LIST_PRICE_CENTS, RATE_INCLUDES, SERVICE_PLAN, formatCents, listedRates, renterPays } from "@shared/pricing";
import type { RentableType } from "@shared/pricing";
import { LANDINGS, LANDING_LIST, MARKET, SERVICE_AREA } from "@shared/seo";
import { usePageTitle } from "@/hooks/use-page-title";
import { formatPrice } from "@/lib/trailer-utils";

const column = "mx-auto max-w-[1200px] px-5";

/** Lettered head over a heavy rule. */
function Sheet({ title, as: Tag = "h3", children }: { title: string; as?: "h2" | "h3"; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <Tag className="lettering border-b-[3px] border-maroon pb-1.5 text-[1.8125rem] !leading-[1.1]">{title}</Tag>
      <div className="mt-1.5 text-[1.0625rem]">{children}</div>
    </div>
  );
}

function DashList({ items }: { items: readonly string[] }) {
  return (
    <ul>
      {items.map((line) => (
        <li key={line} className="flex gap-2.5 py-1.5 leading-snug">
          <span aria-hidden="true" className="mt-2.5 h-[3px] w-[18px] shrink-0 bg-rule" />
          {line}
        </li>
      ))}
    </ul>
  );
}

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
  const Nouns = page.nouns.charAt(0).toUpperCase() + page.nouns.slice(1);

  return (
    <div className="flex min-h-screen flex-col">
      <Header />

      <main className="flex-1">
      {/* The sign, the price board, a trailer from the lot */}
      <SignHero
        title={page.h1}
        line={<>{page.nav} · {MARKET.cityState} · off I-81</>}
        lead={page.lead}
        leadLaterOnPhone
        plate={{
          label: page.nouns,
          price: formatPrice(rate),
          note: type === "reefer" ? "Engine hours included." : "Unlimited miles.",
          cta: page.cta,
          href: "#units",
        }}
        other={{ href: other.path, text: `${other.cta} instead` }}
        unit={heroUnitOf(units)}
        loading={isLoading}
      />

      {/* Units of this type */}
      <section id="units" className="border-t-[5px] border-maroon bg-secondary">
        <div className={`${column} pb-10 pt-5`}>
          <SectionHeading
            title={`${Nouns} available now`}
            lead={isLoading || units.length > 0 ? "Every unit below is on the lot and ready to rent. Apply online in about ten minutes." : undefined}
          />
          {isLoading ? (
            <TrailerGridSkeleton />
          ) : units.length === 0 ? (
            <Panel className="mx-auto max-w-2xl text-center">
              <p className="lettering mb-2 text-[1.8125rem] !leading-[1.1] text-heading">No {page.nouns} are listed right now.</p>
              <p>
                Email <a className="font-bold text-primary underline underline-offset-4" href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a> to ask
                about upcoming availability, or <Link href={other.path} className="font-bold text-primary underline underline-offset-4">{other.cta.toLowerCase()}</Link>.
              </p>
            </Panel>
          ) : (
            <TrailerGrid trailers={units} onQuickView={setQuickView} />
          )}
          <p className="mt-8 text-[1.0625rem] leading-relaxed sm:hidden">{page.lead}</p>
        </div>
      </section>

      {/* What the rate includes, and the plan */}
      <section className="border-t-[5px] border-maroon">
        <div className={`${column} pb-9 pt-6`}>
          <SectionHeading title={`${formatPrice(rate)} a month. That's the whole bill.`} />
          <div className="mx-auto mb-7 max-w-3xl space-y-3 text-[1.0625rem] leading-relaxed">
            {page.body.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </div>

          <div className="grid gap-x-12 gap-y-7 md:grid-cols-2">
            <Sheet title="Included in the rate"><DashList items={includes} /></Sheet>
            <Sheet title="On the lot"><DashList items={page.specs} /></Sheet>
          </div>

          <p className="mt-5 border-t border-maroon pt-3.5 text-[1.0625rem]">
            <strong className="font-bold text-primary">What you still pay:</strong> {renterPays(type)}
          </p>

          <div className="mt-5 grid items-center gap-x-8 gap-y-4 border-b border-t-[3px] border-maroon py-4 md:grid-cols-[1fr_auto]">
            <div>
              <h3 className="lettering text-[1.8125rem] !leading-[1.1]">Optional {SERVICE_PLAN.name}, {formatCents(SERVICE_PLAN.monthlyCents)} a month</h3>
              <p className="mt-1 text-[1.0625rem] font-semibold">{page.plan}</p>
              <p className="mt-1 text-[0.9375rem] text-muted-foreground">{SERVICE_PLAN.scope}</p>
            </div>
            <RentButton href="#units" className="w-full md:w-[320px]">{page.cta}</RentButton>
          </div>
        </div>
      </section>

      {/* Who rents, and where to pick up */}
      <section className="border-t-[5px] border-maroon bg-secondary">
        <div className={`${column} grid items-start gap-x-12 gap-y-8 pb-10 pt-7 lg:grid-cols-2`}>
          <Sheet as="h2" title={`Who rents ${page.nouns} from us`}><DashList items={page.renters} /></Sheet>
          <Sheet as="h2" title={`Pick up in ${YARD.cityState}, off I-81`}>
            <p className="py-1.5 leading-relaxed">{SERVICE_AREA.summary}</p>
            <ul className="mt-3 grid grid-cols-2 border-l border-t border-maroon bg-card sm:grid-cols-3">
              {SERVICE_AREA.towns.map((t) => (
                <li key={`${t.name}-${t.state}`} className="border-b border-r border-maroon px-2 py-2 text-center font-label text-[1.3125rem] leading-tight tracking-[0.03em]">
                  {t.name}, {t.state}
                </li>
              ))}
            </ul>
          </Sheet>
        </div>
      </section>

      {/* FAQ for this type (the server emits the same entries as FAQPage JSON-LD) */}
      <section className="border-t-[5px] border-maroon">
        <div className={`${column} pb-9 pt-6`}>
          <SectionHeading title={`${Nouns}: frequently asked questions`} />
          <dl className="gap-x-12 md:columns-2">
            {faq.map(({ id, q, a }) => (
              <div key={id} className="break-inside-avoid border-t border-maroon pb-5 pt-3">
                <dt className="font-label text-2xl leading-tight tracking-[0.02em] text-heading">{q}</dt>
                <dd className="mt-1 leading-relaxed">{a}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* Closing: rent */}
      <Band>
        <SectionHeading
          title={`Ready to ${page.cta.toLowerCase()}?`}
          lead="Pick a unit, apply online, sign and pay online, pick up at the yard. Most applications are answered within 24 hours."
        />
        <div className="mx-auto max-w-xl text-center">
          <p className="mb-3 font-label text-[clamp(1.375rem,2.4vw,1.6875rem)] leading-tight tracking-[0.03em]">
            <span className="uppercase">{page.nav}</span> <span className="font-display tracking-normal">{formatPrice(rate)}</span> a month, {type === "reefer" ? "hours included" : "unlimited miles"}
          </p>
          <RentButton href="#units" size="xl" className="min-h-[66px] w-full text-[2.125rem]">{page.cta}</RentButton>
          <Button asChild variant="link" className="mt-3">
            <Link href={other.path}>{other.cta}</Link>
          </Button>
        </div>
      </Band>
      </main>

      <Footer rule={false} />
      <TrailerQuickView trailer={quickView} onClose={() => setQuickView(null)} />
    </div>
  );
}
