import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import Header from "@/components/header";
import Footer from "@/components/footer";
import TrailerCard from "@/components/trailer-card";
import TrailerQuickView from "@/components/trailer-quick-view";
import { Band, Panel, PinstripeRule, PricePlate, RentButton, SectionHeading } from "@/components/brand";
import type { PublicTrailer } from "@shared/schema";
import { COMPANY, YARD } from "@shared/constants";
import { faqById } from "@shared/faq";
import { LIST_PRICE_CENTS, RATE_INCLUDES, SERVICE_PLAN, listedRates, renterPays } from "@shared/pricing";
import type { RentableType } from "@shared/pricing";
import { LANDINGS, LANDING_LIST, MARKET, SERVICE_AREA } from "@shared/seo";
import { formatTrailerAlt, formatUnitLabel, isRepresentativePhoto } from "@shared/trailer-format";
import { usePageTitle } from "@/hooks/use-page-title";
import { formatPrice } from "@/lib/trailer-utils";

const column = "mx-auto max-w-[1200px] px-5";

const leadPhoto = (t: PublicTrailer) => t.photos.find((p) => p.isPrimary) ?? t.photos[0];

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
  // The hero shows a listed unit, by preference one photographed itself.
  const heroUnit = units.find((u) => u.photos.length > 0 && !isRepresentativePhoto(leadPhoto(u)?.url)) ?? units.find((u) => u.photos.length > 0);
  const heroPhoto = heroUnit && leadPhoto(heroUnit);
  const Nouns = page.nouns.charAt(0).toUpperCase() + page.nouns.slice(1);

  return (
    <div className="flex min-h-screen flex-col">
      <Header />

      <main className="flex-1">
      {/* Hero: the sign, the price plate, a trailer from the lot */}
      <section className={`${column} grid items-stretch gap-x-8 gap-y-4 pb-7 pt-4 ${isLoading || heroPhoto ? "lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]" : ""}`}>
        <div className="flex min-w-0 flex-col gap-3.5">
          <div>
            <PinstripeRule />
            <h1 className="mt-3 text-[clamp(1.875rem,4.6vw,3.5rem)] uppercase leading-[1.08] [text-shadow:2px_2px_0_hsl(var(--background)),3px_3px_0_hsl(var(--brass))] sm:[text-shadow:2px_2px_0_hsl(var(--background)),4px_4px_0_hsl(var(--brass))]">
              {page.h1}
            </h1>
            <p className="lettering mt-2.5 text-[clamp(1.25rem,2.3vw,1.625rem)] !leading-[1.1]">
              {page.nav} · {MARKET.cityState} · off I-81
            </p>
            <PinstripeRule className="mt-3" />
          </div>
          {/* On a phone the price and the button come before the paragraph. */}
          <p className="text-[1.0625rem] leading-relaxed max-lg:order-last">{page.lead}</p>
          <PricePlate
            as="p"
            label={page.nouns}
            price={formatPrice(rate)}
            per="a month, flat"
            note={type === "reefer" ? "Engine hours included." : "Unlimited miles."}
            action={<RentButton href="#units" size="xl" className="w-full">{page.cta}</RentButton>}
          />
          <Link href={other.path} className="inline-flex min-h-11 items-center self-center font-bold text-primary underline underline-offset-4 hover:decoration-2">
            {other.cta} instead
          </Link>
        </div>

        {(isLoading || heroPhoto) && (
          <figure className="flex flex-col bg-maroon p-1.5 sm:p-2">
            <div className="bg-cream p-1 sm:p-[7px] lg:relative lg:min-h-0 lg:flex-1">
              {heroUnit && heroPhoto ? (
                <img
                  src={heroPhoto.url}
                  alt={formatTrailerAlt(heroUnit, isRepresentativePhoto(heroPhoto.url) ? "representative fleet photo" : undefined)}
                  className="block aspect-[4/3] w-full object-cover object-[50%_35%] sm:aspect-[21/9] lg:absolute lg:inset-[7px] lg:aspect-auto lg:h-[calc(100%-14px)] lg:w-[calc(100%-14px)]"
                />
              ) : (
                <div aria-hidden="true" className="aspect-[4/3] w-full bg-secondary sm:aspect-[21/9] lg:aspect-auto lg:h-full" />
              )}
            </div>
            <figcaption className="lettering min-h-9 px-1 pb-1 pt-2.5 text-center text-[1.375rem] text-cream">
              {heroUnit && heroPhoto && (isRepresentativePhoto(heroPhoto.url) ? "Representative fleet photo" : formatUnitLabel(heroUnit))}
            </figcaption>
          </figure>
        )}
      </section>

      {/* Units of this type */}
      <section id="units" className="border-t-[5px] border-maroon bg-secondary">
        <div className={`${column} pb-10 pt-5`}>
          <SectionHeading
            title={`${Nouns} available now`}
            lead={isLoading || units.length > 0 ? "Every unit below is on the lot and ready to rent. Apply online in about ten minutes." : undefined}
          />
          {isLoading ? (
            <div className="grid gap-x-6 gap-y-8 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
              {[0, 1, 2].map((i) => (
                <div key={i} className="space-y-3">
                  <Skeleton className="aspect-[3/2] w-full border-4 border-maroon sm:aspect-[6/5]" />
                  <Skeleton className="h-8 w-2/3" />
                  <Skeleton className="h-[58px] w-full" />
                </div>
              ))}
            </div>
          ) : units.length === 0 ? (
            <Panel className="mx-auto max-w-2xl text-center">
              <p className="lettering mb-2 text-[1.8125rem] !leading-[1.1] text-heading">No {page.nouns} are listed right now.</p>
              <p>
                Email <a className="font-bold text-primary underline underline-offset-4" href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a> to ask
                about upcoming availability, or <Link href={other.path} className="font-bold text-primary underline underline-offset-4">{other.cta.toLowerCase()}</Link>.
              </p>
            </Panel>
          ) : (
            <div className="grid gap-x-6 gap-y-9 sm:grid-cols-2 lg:grid-cols-3">
              {units.map((t) => (
                <TrailerCard key={t.id} trailer={t} onQuickView={setQuickView} />
              ))}
            </div>
          )}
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
              <h3 className="lettering text-[1.8125rem] !leading-[1.1]">{SERVICE_PLAN.name}</h3>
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
