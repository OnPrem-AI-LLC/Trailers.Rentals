import { useEffect, useRef, useState, useMemo } from "react";
import type { ReactNode } from "react";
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
import { Band, CallTheYard, Panel, PinstripeRule, PricePlate, RentButton, SectionHeading } from "@/components/brand";
import TrailerGrid, { TrailerGridSkeleton } from "@/components/trailer-grid";
import TrailerQuickView from "@/components/trailer-quick-view";
import { Star } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { formatTypeLabel, formatPrice } from "@/lib/trailer-utils";
import type { PublicTrailer, Testimonial } from "@shared/schema";
import { COMPANY, PHONE_HREF, YARD } from "@shared/constants";
import { FAQ } from "@shared/faq";
import { FIRST_PAYMENT_RULE, NEVER_BILLED, RATE_INCLUDES, RATE_LABELS, REFUND_RULE, RESERVE_RULE, REEFER_UNIT, REEFER_UNIT_NOTE, SERVICE_PLAN, formatCents, listedRates, renterPays, servicePlanSummary } from "@shared/pricing";
import { FIRST_PERIOD_RULE } from "@shared/renewal";
import type { ListedRate, RentableType } from "@shared/pricing";
import { HOME, LANDINGS, LANDING_LIST, SERVICE_AREA, homeH1, homeTitle } from "@shared/seo";
import { scrollToHash } from "@/lib/scroll-to-hash";
import { usePageTitle } from "@/hooks/use-page-title";

// Under the price on each plate. The rates come from live inventory, so the numbers can never go stale.
const PLATE_NOTE: Record<RentableType, [string, string]> = {
  reefer: ["Reefer engine hours included.", `${REEFER_UNIT} on every one.`],
  dry_van: ["Unlimited miles.", "Month to month, 30 days' notice."],
};

/** "9 available now: 7 reefers and 2 dry vans." */
function availabilityLine(units: PublicTrailer[]): string {
  const counts = RATE_LABELS.map((l) => ({ ...l, n: units.filter((u) => u.type === l.type).length })).filter((c) => c.n > 0);
  const listed = counts.reduce((sum, c) => sum + c.n, 0);
  const split =
    counts.length > 1 && listed === units.length
      ? `: ${counts.map((c) => `${c.n} ${(c.n === 1 ? c.singular : c.plural).toLowerCase()}`).join(" and ")}`
      : "";
  return `${units.length} available now${split}.`;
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
          className={`w-5 h-5 ${i < (rating ?? 5) ? "fill-brass text-brass" : "fill-transparent text-brass"}`}
        />
      ))}
    </div>
  );
}

const LETTERED = { fontFamily: "var(--font-display)", fontSize: 82 };

/** The painted sign: slab capitals with a brass drop shade, "for" in script. Drawn as SVG so it fills its column at any width. */
function LetteredSign() {
  const words = (dx: number, dy: number) => (
    <>
      <text x={dx} y={65 + dy} textLength={376} lengthAdjust="spacingAndGlyphs">TRAILERS</text>
      <text x={483 + dx} y={65 + dy} textLength={207} lengthAdjust="spacingAndGlyphs">RENT</text>
    </>
  );
  return (
    <svg viewBox="0 0 694 76" role="img" aria-label={HOME.sign} className="block h-auto w-full overflow-visible">
      <g style={LETTERED} className="fill-brass">{words(5, 4)}</g>
      <g style={LETTERED} className="fill-maroon stroke-background" strokeWidth={4} paintOrder="stroke">{words(0, 0)}</g>
      <text x={386} y={58} textLength={86} lengthAdjust="spacingAndGlyphs" style={{ fontFamily: "var(--font-script)", fontSize: 68 }} className="fill-maroon">for</text>
    </svg>
  );
}

function PaintedStar() {
  return (
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" className="shrink-0 fill-rule">
      <path d="M12 1l3.2 7.4 8 .7-6.1 5.3 1.9 7.8L12 18l-7 4.2 1.9-7.8L.8 9.1l8-.7z" />
    </svg>
  );
}

/** A column of the rate sheet: lettered head over a heavy rule. */
function SheetColumn({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <h3 className="lettering border-b-[3px] border-maroon pb-1.5 text-[1.8125rem]">{title}</h3>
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

/** "Reefers $1,790 a month. Dry vans $1,390. That's the whole bill." */
function wholeBill(rates: ListedRate[]): string {
  return rates.length
    ? `${rates.map((r, i) => `${r.plural} ${formatPrice(r.cents)}${i === 0 ? " a month" : ""}.`).join(" ")} That's the whole bill.`
    : "One flat rate per trailer. That's the whole bill.";
}

/** "Rent a reefer", "Rent a dry van": links to the two rental pages. */
function RentalLinks({ className = "" }: { className?: string }) {
  return (
    <p className={`flex flex-wrap justify-center gap-x-8 ${className}`}>
      {LANDING_LIST.map((l) => (
        <Link key={l.path} href={l.path} className="inline-flex min-h-11 items-center font-bold text-primary underline underline-offset-4 hover:decoration-2">{l.cta}</Link>
      ))}
    </p>
  );
}

const column = "mx-auto max-w-[1200px] px-5";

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
    () => {
      // Reefers, then dry vans, as everywhere else on the page.
      const place = (t: string) => { const i = RATE_LABELS.findIndex((l) => l.type === t); return i < 0 ? RATE_LABELS.length : i; };
      return Array.from(new Set(allAvailable.map((t) => t.type))).sort((a, b) => place(a) - place(b) || a.localeCompare(b));
    },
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

  // Arriving from another page at /#trailers: the section exists only now. Once
  // the list has loaded the page is longer, so go there again, unless the
  // visitor has started scrolling in the meantime.
  const arrivedAt = useRef<number | null>(null);
  useEffect(() => {
    if (arrivedAt.current !== null && Math.abs(window.scrollY - arrivedAt.current) > 2) return;
    if (scrollToHash("instant")) arrivedAt.current = window.scrollY;
  }, [isLoading]);

  const filtered = filterType !== "all" || filterLocation !== "all";
  const rateOf = (type: RentableType) => rates.find((r) => r.type === type);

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
    <div className="min-h-screen flex flex-col">
      <Header />

      <main className="flex-1">
      {/* ── Hero: the sign, the two rates, the trailer ───────────── */}
      <section className={`${column} grid gap-x-8 gap-y-3.5 pb-6 pt-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] lg:grid-rows-[auto_auto_1fr]`}>
        <div className="min-w-0">
          <PinstripeRule />
          <div className="mt-2.5">
            <LetteredSign />
            <p className="mt-2 flex items-center justify-center gap-2 sm:gap-2.5">
              <span aria-hidden="true" className="pinstripe min-w-2 flex-1 max-sm:hidden" />
              <PaintedStar />
              <span className="lettering text-center text-[clamp(1.25rem,2.3vw,1.8125rem)] max-sm:!tracking-[0.02em] !leading-[1.1] text-foreground">{HOME.line}</span>
              <PaintedStar />
              <span aria-hidden="true" className="pinstripe min-w-2 flex-1 max-sm:hidden" />
            </p>
          </div>
        </div>

        {/* On a phone the two rates and their buttons come before the sentences. */}
        <div className="text-center max-lg:order-1 lg:order-none">
          <h1 className="text-balance font-sans text-[1.0625rem] font-extrabold leading-snug">{homeH1(rates)}</h1>
          <p className="mt-1 text-balance text-[0.9375rem] font-semibold leading-snug">{HOME.lead}</p>
        </div>

        <div className={`grid gap-3 ${isLoading || rates.length > 1 ? "grid-cols-2" : ""}`}>
          {isLoading
            ? RATE_LABELS.map((l) => <PricePlate key={l.type} label={l.plural} price={<Skeleton className="mx-auto my-2 h-10 w-3/4" />} className="min-h-[178px] sm:min-h-[310px]" />)
            : rates.length > 0
              ? rates.map((r) => (
                  <PricePlate
                    key={r.type}
                    label={r.plural}
                    price={formatPrice(r.cents)}
                    per="a month, flat"
                    note={<>{PLATE_NOTE[r.type][0]}<br />{PLATE_NOTE[r.type][1]}</>}
                    action={
                      <RentButton href={LANDINGS[r.type].path} className="w-full px-1 text-[1.4375rem] tracking-[0.03em] sm:text-[1.8125rem] sm:tracking-wider">{LANDINGS[r.type].cta}</RentButton>
                    }
                  />
                ))
              : (
                  <PricePlate
                    label="One flat rate per trailer"
                    note={<>Reefer engine hours included.<br />Unlimited miles, month to month.</>}
                    action={<RentButton href="/#trailers" className="w-full">Rent a trailer</RentButton>}
                  />
                )}
        </div>

        <figure className="bg-maroon p-1.5 max-lg:order-2 sm:p-2 lg:col-start-2 lg:row-span-3 lg:row-start-1 lg:flex lg:flex-col">
          <div className="bg-cream p-1 sm:p-[7px] lg:relative lg:min-h-0 lg:flex-1">
            <img
              src="/attached_assets/5213/5213-1.jpg"
              alt="Reefer 5213 in the yard, Deluxe Logistics Inc. lettered on its side"
              className="block aspect-video w-full sm:aspect-[21/9] object-cover object-[50%_32%] lg:absolute lg:inset-[7px] lg:aspect-auto lg:h-[calc(100%-14px)] lg:w-[calc(100%-14px)]"
            />
          </div>
          <figcaption className="lettering hidden px-1 pb-1 pt-2.5 text-center text-[1.375rem] text-cream sm:block">
            At the yard in {YARD.city}
          </figcaption>
        </figure>
      </section>

      {/* ── Trailer inventory ─────────────────────────────────────── */}
      <section id="trailers" className="border-t-[5px] border-maroon bg-secondary">
        <div className={`${column} pb-10 pt-5`}>
          <SectionHeading
            title={HOME.headings.units}
            lead={allAvailable.length > 0 ? `${availabilityLine(allAvailable)} The price on the listing is the price on the invoice.` : undefined}
          />

          {(types.length > 1 || locations.length > 1) && (
            <div className="-mt-1 mb-6 flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
              {types.length > 1 && (
                <div role="group" aria-label="Trailer type" className="flex flex-wrap border-2 border-maroon">
                  {["all", ...types].map((t) => (
                    <button
                      key={t}
                      type="button"
                      aria-pressed={filterType === t}
                      onClick={() => setFilterType(t)}
                      className={`lettering min-h-11 border-r-2 border-maroon px-4 text-[1.375rem] last:border-r-0 ${filterType === t ? "bg-maroon text-cream" : "bg-card text-heading hover:bg-accent"}`}
                    >
                      {t === "all" ? "All" : RATE_LABELS.find((l) => l.type === t)?.plural ?? formatTypeLabel(t)}
                    </button>
                  ))}
                </div>
              )}
              {locations.length > 1 && (
                <Select value={filterLocation} onValueChange={setFilterLocation}>
                  <SelectTrigger className="w-48" aria-label="Location">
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
              <span className="text-[0.9375rem] font-semibold" aria-live="polite">
                {available.length} of {allAvailable.length} unit{allAvailable.length !== 1 ? "s" : ""}
              </span>
            </div>
          )}

          {isLoading ? (
            <TrailerGridSkeleton />
          ) : available.length === 0 ? (
            <Panel className="mx-auto max-w-2xl text-center">
              <h3 className="lettering mb-2 text-[1.8125rem]">
                {filtered ? "No trailers match your filters" : "No trailers available right now"}
              </h3>
              <p className="mb-5">
                {filtered ? "Try changing your filter selections." : "Check back soon or reach out to discuss your needs."}
              </p>
              {filtered ? (
                <Button variant="outline" onClick={() => { setFilterType("all"); setFilterLocation("all"); }}>
                  Clear Filters
                </Button>
              ) : (
                <Button asChild><a href="#contact">Contact Us</a></Button>
              )}
            </Panel>
          ) : (
            <TrailerGrid trailers={available} onQuickView={setQuickView} />
          )}
        </div>
      </section>

      {/* ── How renting works ─────────────────────────────────────── */}
      <Band>
        <SectionHeading title={HOME.headings.how} />
        <ol className="grid gap-x-8 gap-y-5 md:grid-cols-3">
          {HOME.steps.map(({ title, detail }, i) => (
            <li key={title} className="flex gap-4 border-t border-gilt pt-3.5">
              <span aria-hidden="true" className="shrink-0 font-display text-[4.125rem] leading-[0.95] text-gilt">{i + 1}</span>
              <div>
                <h3 className="font-label text-[1.9375rem] font-normal uppercase leading-[1.1] tracking-[0.03em] text-foreground">{title}</h3>
                <p className="mt-1 text-[1.0625rem] font-semibold leading-snug">{detail}</p>
              </div>
            </li>
          ))}
        </ol>
        <RentButton href="/#trailers" size="xl" className="mx-auto mt-7 flex w-full max-w-[380px]">Rent a trailer</RentButton>
      </Band>

      {/* ── The rate sheet ────────────────────────────────────────── */}
      <section id="pricing" className={`${column} pb-9 pt-7`}>
        <SectionHeading title={HOME.headings.rate} lead={wholeBill(rates)} />
        <p className="mx-auto max-w-3xl text-center text-[1.0625rem]">
          Trailer leases have a habit of billing the rent, then metering the rest: miles, reefer hours, fees.
          Ours doesn't. The price on the listing is the price on the invoice.
        </p>
        <RentalLinks className="mb-6 mt-1" />

        <div className="grid gap-x-12 gap-y-7 md:grid-cols-2">
          <SheetColumn title="In the monthly rate">
            <DashList items={RATE_INCLUDES} />
          </SheetColumn>
          <SheetColumn title="Never on your invoice">
            <DashList items={NEVER_BILLED} />
          </SheetColumn>
        </div>

        <p className="mt-5 border-t border-maroon pt-3.5 text-[1.0625rem] font-bold">{FIRST_PAYMENT_RULE} {FIRST_PERIOD_RULE}</p>
        <p className="mt-2 text-[1.0625rem]">
          <strong className="font-bold text-primary">Pay in full or reserve:</strong> {RESERVE_RULE}
        </p>
        <p className="mt-2 text-[1.0625rem]">
          <strong className="font-bold text-primary">If you cancel:</strong> {REFUND_RULE}
        </p>
        <p className="mt-2 text-[1.0625rem]">
          <strong className="font-bold text-primary">What you still pay:</strong> {renterPays()}
        </p>
        <p className="mt-2 text-[1.0625rem]">
          <strong className="font-bold text-primary">{REEFER_UNIT} on every reefer:</strong> {REEFER_UNIT_NOTE} The hours are included, so run it the way the load needs.
        </p>

        <div className="mt-5 grid items-center gap-x-8 gap-y-4 border-b border-t-[3px] border-maroon py-4 md:grid-cols-[1fr_auto]">
          <div>
            <h3 className="lettering text-[1.8125rem] !leading-[1.1]">
              Optional {SERVICE_PLAN.name}, {formatCents(SERVICE_PLAN.monthlyCents)} a month
            </h3>
            <p className="mt-1 text-[1.0625rem] font-semibold">{servicePlanSummary()}</p>
            <ul className="my-1.5 flex flex-wrap gap-x-7 gap-y-1">
              {SERVICE_PLAN.covers.map((item) => (
                <li key={item} className="flex items-center gap-2.5 font-semibold">
                  <span aria-hidden="true" className="h-[3px] w-[18px] shrink-0 bg-rule" />
                  {item}
                </li>
              ))}
            </ul>
            <p className="mt-1">
              Tires and brakes are the two biggest surprise bills on a trailer. For {formatCents(SERVICE_PLAN.monthlyCents)} a month they stop being surprises.
            </p>
            <p className="mt-1 text-[0.9375rem] text-muted-foreground">
              {SERVICE_PLAN.scope} Add it when you apply; it's billed with your rent.
            </p>
          </div>
          <RentButton href="/#trailers" className="w-full md:w-[320px]">Rent a trailer</RentButton>
        </div>
      </section>

      {/* ── Areas served ─────────────────────────────────────────── */}
      <section id="areas" className="border-t-[5px] border-maroon bg-secondary">
        <div className={`${column} pb-9 pt-6`}>
          <SectionHeading title={HOME.headings.areas} />
          <p className="mx-auto max-w-3xl text-center text-[1.0625rem]">{SERVICE_AREA.summary}</p>
          <h3 className="lettering mb-3 mt-6 text-center text-[1.625rem]">Carriers drive in from</h3>
          <ul className="grid grid-cols-2 border-l border-t border-maroon bg-card sm:grid-cols-3 lg:grid-cols-6">
            {SERVICE_AREA.towns.map((t) => (
              <li key={`${t.name}-${t.state}`} className="border-b border-r border-maroon px-2 py-2.5 text-center font-label text-[1.375rem] leading-tight tracking-[0.03em]">
                {t.name}, {t.state}
              </li>
            ))}
          </ul>
          <p className="mt-4 text-center font-semibold">
            Serving carriers across {SERVICE_AREA.states.map((s) => s.name).join(", ")}. Unlimited miles once you're on the road.
          </p>
          <RentalLinks />
        </div>
      </section>

      {/* ── FAQ (the server emits this same list as FAQPage JSON-LD) ── */}
      <section id="faq" className="border-t-[5px] border-maroon">
        <div className={`${column} pb-9 pt-6`}>
          <SectionHeading title={HOME.headings.faq} />
          <dl className="gap-x-12 md:columns-2">
            {FAQ.map(({ id, q, a }) => (
              <div key={id} className="break-inside-avoid border-t border-maroon pb-5 pt-3">
                <dt className="font-label text-2xl leading-tight tracking-[0.02em] text-heading">{q}</dt>
                <dd className="mt-1 leading-relaxed">{a}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* ── Testimonials ─────────────────────────────────────────── */}
      {testimonials.length > 0 && (
        <section className="border-t-[5px] border-maroon">
          <div className={`${column} pb-9 pt-6`}>
            <SectionHeading title="What carriers say" />
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {testimonials.map((t) => (
                <figure key={t.id} className="flex flex-col gap-3 border-2 border-maroon bg-card p-5">
                  <StarRating rating={t.rating} />
                  <blockquote className="flex-1 leading-relaxed">&ldquo;{t.quote}&rdquo;</blockquote>
                  <figcaption className="border-t border-brass pt-2.5">
                    <p className="font-bold">{t.customerName}</p>
                    {t.companyName && <p className="text-[0.9375rem] text-muted-foreground">{t.companyName}</p>}
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* ── Contact ──────────────────────────────────────────────── */}
      <section id="contact" className="border-t-[5px] border-maroon bg-secondary">
        <div className={`${column} pb-10 pt-6`}>
          <SectionHeading title="Questions? We'll get back to you fast." />
          <div className="grid items-start gap-x-12 gap-y-7 lg:grid-cols-2">
            <div>
              <p className="text-[1.0625rem]">
                Not sure what trailer fits your operation? Want to know more about our rates or availability?
                Drop us a message and we'll respond within one business day.
              </p>
              <dl className="mt-5 text-[1.0625rem]">
                <div className="border-t border-maroon py-3">
                  <dt className="lettering text-[1.375rem] text-heading">Email</dt>
                  <dd>
                    <a href={`mailto:${COMPANY.email}`} className="inline-flex min-h-11 items-center font-bold text-primary underline underline-offset-4 hover:decoration-2">
                      {COMPANY.email}
                    </a>
                  </dd>
                </div>
                {PHONE_HREF && (
                  <div className="border-t border-maroon py-3">
                    <dt className="lettering text-[1.375rem] text-heading">Phone</dt>
                    <dd>
                      <a href={PHONE_HREF} className="inline-flex min-h-11 items-center text-2xl font-black text-primary underline-offset-4 hover:underline">{COMPANY.phone}</a>
                    </dd>
                  </div>
                )}
                <div className="border-t border-maroon py-3">
                  <dt className="lettering mb-1 text-[1.375rem] text-heading">Hours</dt>
                  <dd>{COMPANY.hours}</dd>
                </div>
                <div className="border-y border-maroon py-3">
                  <dt className="lettering mb-1 text-[1.375rem] text-heading">The yard</dt>
                  <dd>{YARD.fullAddress}, {YARD.landmark}</dd>
                </div>
              </dl>
            </div>

            <Panel>
              {contactSent ? (
                <div className="py-8 text-center" role="status">
                  <h3 className="font-display text-3xl font-normal">Message sent!</h3>
                  <p className="mb-5 mt-2">We'll get back to you within one business day.</p>
                  <Button variant="outline" onClick={() => setContactSent(false)}>Send another message</Button>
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
                        <FormLabel>Full Name</FormLabel>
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
                        <FormLabel>Email</FormLabel>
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
                        <FormLabel>Phone (optional)</FormLabel>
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
                        <FormLabel>Subject</FormLabel>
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
                      <FormLabel>Message</FormLabel>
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
                <Button type="submit" size="lg" disabled={contactMut.isPending} className="w-full">
                  {contactMut.isPending ? "Sending..." : "Send Message"}
                </Button>
              </form>
            </Form>
              )}
            </Panel>
          </div>
        </div>
      </section>

      {/* ── Closing: rent ─────────────────────────────────────────── */}
      <Band>
        <SectionHeading title="Ready to hook up?" titleClassName="text-foreground" />
        <div className="grid gap-x-7 gap-y-5 md:grid-cols-2">
          {LANDING_LIST.map((l) => {
            const rate = rateOf(l.type);
            return (
              <div key={l.path}>
                <p className="mb-2 text-center font-label text-[clamp(1.375rem,2.4vw,1.6875rem)] leading-tight tracking-[0.03em]">
                  <span className="uppercase">{l.nav}</span>
                  {rate ? <> <span className="font-display tracking-normal">{formatPrice(rate.cents)}</span> a month, </> : ", "}
                  {l.type === "reefer" ? "hours included" : "unlimited miles"}
                </p>
                <RentButton href={l.path} size="xl" className="min-h-[66px] w-full text-[2.125rem]">{l.cta}</RentButton>
              </div>
            );
          })}
        </div>
        <div className={`mt-6 grid gap-x-9 gap-y-5 border-t border-brass pt-5 ${PHONE_HREF ? "md:grid-cols-2" : "text-center"}`}>
          <CallTheYard large label={`Or call the yard, ${COMPANY.hours}`} className="max-md:text-center" />
          <div className={PHONE_HREF ? "max-md:text-center" : ""}>
            <p className="lettering text-[1.6875rem] text-gilt">The yard: {YARD.cityState}</p>
            <p className="mt-1 text-[1.0625rem]">
              {YARD.landmark.charAt(0).toUpperCase() + YARD.landmark.slice(1)}. {COMPANY.hours}.
            </p>
            <a href={`mailto:${COMPANY.email}`} className="inline-flex min-h-11 items-center font-bold underline underline-offset-4 hover:decoration-2">{COMPANY.email}</a>
          </div>
        </div>
      </Band>
      </main>

      <TrailerQuickView trailer={quickView} onClose={() => setQuickView(null)} />

      <Footer rule={false} />
    </div>
  );
}
