import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import Header from "@/components/header";
import Footer from "@/components/footer";
import SignHero, { heroUnitOf } from "@/components/sign-hero";
import TrailerGrid, { TrailerGridSkeleton } from "@/components/trailer-grid";
import TrailerQuickView from "@/components/trailer-quick-view";
import { Band, Panel, RentButton, SectionHeading } from "@/components/brand";
import type { PublicTrailer } from "@shared/schema";
import { faqById } from "@shared/faq";
import { GUIDE_LIST } from "@shared/guides";
import type { Guide, GuideSection } from "@shared/guides";
import { LIST_PRICE_CENTS, listedRates } from "@shared/pricing";
import { LANDINGS, LANDING_LIST } from "@shared/seo";
import { usePageTitle } from "@/hooks/use-page-title";
import { formatPrice } from "@/lib/trailer-utils";

const column = "mx-auto max-w-[1200px] px-5";
const textLink = "inline-flex min-h-11 items-center font-bold text-primary underline underline-offset-4 hover:decoration-2";

/** One section of the guide's text. */
function GuideText({ section: s }: { section: GuideSection }) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 border-b-[3px] border-maroon pb-2 text-[clamp(1.375rem,3vw,1.75rem)] leading-[1.15]">{s.heading}</h2>
      {s.paragraphs?.map((p) => (
        <p key={p} className="mb-3 text-[1.0625rem] leading-[1.7]">{p}</p>
      ))}
      {s.bullets && (
        <ul className="text-[1.0625rem]">
          {s.bullets.map((b) => (
            <li key={b} className="flex gap-2.5 py-1.5 leading-relaxed">
              <span aria-hidden="true" className="mt-3 h-[3px] w-[18px] shrink-0 bg-rule" />
              {b}
            </li>
          ))}
        </ul>
      )}
      {s.table && (
        <div className="overflow-x-auto border-4 border-double border-maroon bg-card px-3 sm:px-5">
          <table className="w-full text-[1.0625rem]">
            <thead>
              <tr className="border-b-2 border-maroon text-left">
                {s.table.head.map((h) => (
                  <th key={h} className="lettering py-3 pr-4 text-2xl text-heading last:pr-0">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.table.rows.map((row) => (
                <tr key={row[0]} className="border-b border-brass last:border-0">
                  {row.map((cell, i) => (
                    <td key={i} className={`py-3 pr-4 align-top leading-snug last:pr-0 ${i === 0 ? "" : "font-bold text-heading"}`}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// A guide page (Virginia, cost). The copy lives in shared/guides.ts and the
// server pre-renders the same sections for crawlers.
export default function GuidePage({ guide }: { guide: Guide }) {
  usePageTitle(guide.title);
  const [quickView, setQuickView] = useState<PublicTrailer | null>(null);
  const others = GUIDE_LIST.filter((g) => g.path !== guide.path);

  const { data: trailers = [], isLoading } = useQuery<PublicTrailer[]>({
    queryKey: ["/api/trailers"],
    queryFn: async () => {
      const res = await fetch("/api/trailers");
      if (!res.ok) throw new Error("Failed to load trailers");
      return res.json();
    },
  });
  const reefers = useMemo(() => trailers.filter((t) => t.status === "available" && t.type === "reefer"), [trailers]);
  // The rate the listed units share; the list price while nothing is listed.
  const rates = useMemo(() => listedRates(trailers.filter((t) => t.status === "available")), [trailers]);
  const faq = faqById(guide.faq);

  return (
    <div className="flex min-h-screen flex-col">
      <Header />

      <main className="flex-1">
      <SignHero
        title={guide.h1}
        line={guide.eyebrow}
        lead={guide.lead}
        plate={{
          label: LANDINGS.reefer.nouns,
          price: formatPrice(rates.find((r) => r.type === "reefer")?.cents ?? LIST_PRICE_CENTS.reefer),
          note: "Engine hours included.",
          cta: LANDINGS.reefer.cta,
          href: "#units",
        }}
        other={{ href: LANDINGS.dry_van.path, text: `${LANDINGS.dry_van.cta} instead` }}
        unit={heroUnitOf(reefers)}
        loading={isLoading}
      />

      <div className="mx-auto max-w-4xl px-5 pb-9"><GuideText section={guide.sections[0]} /></div>

      {/* A few to rent before the rest of the reading; the full list is below. */}
      {(isLoading || reefers.length > 0) && (
        <section aria-label="Reefers to rent now" className="border-y-[5px] border-maroon bg-secondary">
          <div className={`${column} pb-9 pt-7`}>
            {isLoading ? <TrailerGridSkeleton /> : <TrailerGrid trailers={reefers.slice(0, 3)} onQuickView={setQuickView} />}
          </div>
        </section>
      )}

      <div className="mx-auto max-w-4xl px-5 pb-10">
        {guide.sections.slice(1).map((s) => <GuideText key={s.heading} section={s} />)}
      </div>

      <section id="units" className="border-t-[5px] border-maroon bg-secondary">
        <div className={`${column} pb-10 pt-5`}>
          <SectionHeading title="Reefers available now" lead={isLoading || reefers.length > 0 ? "Every unit below is on the lot and ready to rent." : undefined} />
          {isLoading ? (
            <TrailerGridSkeleton />
          ) : reefers.length === 0 ? (
            <Panel className="mx-auto max-w-2xl text-center">
              <p className="text-[1.0625rem]">
                No reefers are listed right now. <Link href="/" className="font-bold text-primary underline underline-offset-4">See all available trailers</Link>.
              </p>
            </Panel>
          ) : (
            <TrailerGrid trailers={reefers} onQuickView={setQuickView} />
          )}
        </div>
      </section>

      <section className="border-t-[5px] border-maroon">
        <div className={`${column} pb-7 pt-6`}>
          <SectionHeading title="Frequently asked questions" />
          <dl className="gap-x-12 md:columns-2">
            {faq.map(({ id, q, a }) => (
              <div key={id} className="break-inside-avoid border-t border-maroon pb-5 pt-3">
                <dt className="font-label text-2xl leading-tight tracking-[0.02em] text-heading">{q}</dt>
                <dd className="mt-1 leading-relaxed">{a}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-x-6 border-t border-maroon pt-3">
            {others.map((g) => (
              <Link key={g.path} href={g.path} className={textLink}>{g.nav}</Link>
            ))}
          </div>
        </div>
      </section>

      {/* Closing: rent */}
      <Band>
        <SectionHeading title="Ready to rent?" />
        <div className="grid gap-x-7 gap-y-5 md:grid-cols-2">
          {LANDING_LIST.map((l) => (
            <div key={l.path}>
              <p className="mb-2 text-center font-label text-[clamp(1.375rem,2.4vw,1.6875rem)] leading-tight tracking-[0.03em]">
                <span className="uppercase">{l.nav}</span>{" "}
                <span className="font-display tracking-normal">{formatPrice(rates.find((r) => r.type === l.type)?.cents ?? LIST_PRICE_CENTS[l.type])}</span> a month, {l.type === "reefer" ? "hours included" : "unlimited miles"}
              </p>
              <RentButton href={l.path} size="xl" className="min-h-[66px] w-full text-[2.125rem]">{l.cta}</RentButton>
            </div>
          ))}
        </div>
      </Band>
      </main>

      <Footer rule={false} />
      <TrailerQuickView trailer={quickView} onClose={() => setQuickView(null)} />
    </div>
  );
}
