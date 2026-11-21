import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import Header from "@/components/header";
import Footer from "@/components/footer";
import TrailerCard from "@/components/trailer-card";
import TrailerQuickView from "@/components/trailer-quick-view";
import { ArrowRight, CheckCircle2, Snowflake } from "lucide-react";
import type { PublicTrailer } from "@shared/schema";
import { faqById } from "@shared/faq";
import { GUIDE_LIST } from "@shared/guides";
import type { Guide } from "@shared/guides";
import { LANDINGS } from "@shared/seo";
import { usePageTitle } from "@/hooks/use-page-title";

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
  const faq = faqById(guide.faq);

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground">
      <Header />

      <section className="relative px-4 sm:px-6 lg:px-8 pt-16 pb-14 overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{ background: "radial-gradient(ellipse 80% 60% at 50% -10%, hsl(352 65% 20% / 0.3), transparent)" }}
        />
        <div className="max-w-4xl mx-auto relative">
          <div className="flex items-center gap-2 mb-5">
            <div className="w-8 h-px bg-primary" />
            <span className="text-xs font-bold uppercase tracking-[0.25em] text-primary">{guide.eyebrow}</span>
          </div>
          <h1 className="text-4xl sm:text-5xl font-black leading-tight tracking-tight mb-5">{guide.h1}</h1>
          <p className="text-lg text-muted-foreground leading-relaxed mb-8">{guide.lead}</p>
          <div className="flex flex-wrap items-center gap-4">
            <a href="#units">
              <Button size="lg" className="bg-primary hover:bg-primary/90 text-white font-bold gap-2 h-12 px-8">
                <Snowflake className="w-5 h-5" />
                See available reefers
              </Button>
            </a>
            <Link href={LANDINGS.dry_van.path} className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors">
              {LANDINGS.dry_van.cta} instead <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </section>

      <section className="border-t border-border py-14 px-4 sm:px-6 lg:px-8">
        <div className="max-w-4xl mx-auto space-y-12">
          {guide.sections.map((s) => (
            <div key={s.heading}>
              <h2 className="text-2xl font-black tracking-tight mb-4">{s.heading}</h2>
              {s.paragraphs?.map((p) => (
                <p key={p} className="text-muted-foreground leading-relaxed mb-3">{p}</p>
              ))}
              {s.bullets && (
                <ul className="space-y-2.5 mt-2">
                  {s.bullets.map((b) => (
                    <li key={b} className="flex items-start gap-2.5 text-sm">
                      <CheckCircle2 className="w-4 h-4 text-primary mt-0.5 flex-shrink-0" />
                      {b}
                    </li>
                  ))}
                </ul>
              )}
              {s.table && (
                <div className="overflow-x-auto bg-card border border-border rounded-xl">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border text-left">
                        {s.table.head.map((h) => (
                          <th key={h} className="px-4 py-3 text-xs font-bold uppercase tracking-wider text-muted-foreground">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {s.table.rows.map((row) => (
                        <tr key={row[0]} className="border-b border-border last:border-0">
                          {row.map((cell, i) => (
                            <td key={i} className={`px-4 py-3 align-top ${i === 0 ? "font-semibold" : "text-muted-foreground"}`}>{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <section id="units" className="border-t border-border py-14 px-4 sm:px-6 lg:px-8 bg-card">
        <div className="max-w-7xl mx-auto">
          <h2 className="text-3xl font-black tracking-tight mb-2">Reefers available now</h2>
          <p className="text-muted-foreground text-sm mb-8">Every unit below is on the lot and ready to rent.</p>
          {isLoading ? (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {[0, 1, 2].map((i) => <Skeleton key={i} className="h-80 rounded-xl" />)}
            </div>
          ) : reefers.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No reefers are listed right now. <Link href="/" className="text-primary hover:underline">See all available trailers</Link>.
            </p>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {reefers.map((t) => <TrailerCard key={t.id} trailer={t} onQuickView={setQuickView} />)}
            </div>
          )}
        </div>
      </section>

      <section className="border-t border-border py-14 px-4 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto">
          <h2 className="text-2xl font-black tracking-tight mb-10">Frequently asked questions</h2>
          <dl className="grid md:grid-cols-2 gap-x-12 gap-y-8">
            {faq.map(({ id, q, a }) => (
              <div key={id}>
                <dt className="font-bold text-foreground mb-1.5">{q}</dt>
                <dd className="text-sm text-muted-foreground leading-relaxed">{a}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-5 mt-10">
            {[LANDINGS.reefer, ...others].map((l) => (
              <Link key={l.path} href={l.path} className="inline-flex items-center gap-1.5 text-sm font-bold text-primary hover:underline">
                {"cta" in l ? l.cta : l.nav} <ArrowRight className="w-4 h-4" />
              </Link>
            ))}
          </div>
        </div>
      </section>

      <Footer />
      <TrailerQuickView trailer={quickView} onClose={() => setQuickView(null)} />
    </div>
  );
}
