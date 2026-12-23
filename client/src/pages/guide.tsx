import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Skeleton } from "@/components/ui/skeleton";
import Header from "@/components/header";
import Footer from "@/components/footer";
import TrailerCard from "@/components/trailer-card";
import TrailerQuickView from "@/components/trailer-quick-view";
import { Band, PageTitle, Panel, RentButton, SectionHeading } from "@/components/brand";
import type { PublicTrailer } from "@shared/schema";
import { faqById } from "@shared/faq";
import { GUIDE_LIST } from "@shared/guides";
import type { Guide } from "@shared/guides";
import { LIST_PRICE_CENTS, listedRates } from "@shared/pricing";
import { LANDINGS, LANDING_LIST } from "@shared/seo";
import { usePageTitle } from "@/hooks/use-page-title";
import { formatPrice } from "@/lib/trailer-utils";

const column = "mx-auto max-w-[1200px] px-5";
const textLink = "inline-flex min-h-11 items-center font-bold text-primary underline underline-offset-4 hover:decoration-2";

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
      <article className="mx-auto max-w-4xl px-5 pb-10 pt-7">
        <PageTitle kicker={guide.eyebrow} title={guide.h1} />
        <p className="text-[1.1875rem] leading-relaxed">{guide.lead}</p>
        <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2">
          <RentButton href="#units" size="xl" className="w-full sm:w-[320px]">{LANDINGS.reefer.cta}</RentButton>
          <Link href={LANDINGS.dry_van.path} className={textLink}>{LANDINGS.dry_van.cta} instead</Link>
        </div>

        {guide.sections.map((s) => (
          <section key={s.heading} className="mt-9">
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
        ))}
      </article>

      <section id="units" className="border-t-[5px] border-maroon bg-secondary">
        <div className={`${column} pb-10 pt-5`}>
          <SectionHeading title="Reefers available now" lead={isLoading || reefers.length > 0 ? "Every unit below is on the lot and ready to rent." : undefined} />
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
          ) : reefers.length === 0 ? (
            <Panel className="mx-auto max-w-2xl text-center">
              <p className="text-[1.0625rem]">
                No reefers are listed right now. <Link href="/" className="font-bold text-primary underline underline-offset-4">See all available trailers</Link>.
              </p>
            </Panel>
          ) : (
            <div className="grid gap-x-6 gap-y-9 sm:grid-cols-2 lg:grid-cols-3">
              {reefers.map((t) => <TrailerCard key={t.id} trailer={t} onQuickView={setQuickView} />)}
            </div>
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
