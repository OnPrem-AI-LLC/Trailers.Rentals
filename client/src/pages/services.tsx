import { Button } from "@/components/ui/button";
import Header from "@/components/header";
import Footer from "@/components/footer";
import { Band, PageTitle, PricePlate, RentButton, SectionHeading, SectionLink } from "@/components/brand";
import { LIST_PRICE_CENTS, REEFER_UNIT, REEFER_UNIT_NOTE, SERVICE_PLAN, formatCents, servicePlanWork } from "@shared/pricing";
import { LANDINGS, LANDING_LIST, SERVICES_TITLE } from "@shared/seo";
import { usePageTitle } from "@/hooks/use-page-title";

const REEFER_RATE = formatCents(LIST_PRICE_CENTS.reefer);
const DRY_VAN_RATE = formatCents(LIST_PRICE_CENTS.dry_van);

const TRAILER_TYPES = [
  {
    id: "reefers",
    landing: LANDINGS.reefer,
    photo: { src: "/attached_assets/5213/5213-1.jpg", alt: "Reefer 5213, Deluxe Logistics Inc. lettered on its side", caption: "Reefer 5213" },
    name: "Refrigerated (Reefer) Trailers",
    tagline: "Temperature-controlled freight, all year long.",
    rate: REEFER_RATE,
    rateNote: "Engine hours included.",
    description:
      `Produce, meat, dairy, frozen. Every reefer on the lot runs a ${REEFER_UNIT} unit, and the engine hours are included in the rate, so run it the way the load needs.`,
    specs: [
      `${REEFER_UNIT} reefer unit on every trailer`,
      REEFER_UNIT_NOTE.replace(/\.$/, ""),
      "Reefer engine hours included in the monthly rate",
      "Utility 3000R, Hyundai and Wabash bodies",
      "Roll-up or swing rear doors",
    ],
    useCases: ["Produce & fresh food", "Frozen goods", "Pharmaceutical/cold-chain", "Dairy & meat transport"],
  },
  {
    id: "dry-vans",
    landing: LANDINGS.dry_van,
    photo: { src: "/attached_assets/5821/5821-2.jpg", alt: "Dry van 5821, a white 53-foot van trailer", caption: "Dry van 5821" },
    name: "Dry Van Trailers",
    tagline: "The workhorse of freight — ready when you are.",
    rate: DRY_VAN_RATE,
    rateNote: "Unlimited miles.",
    description:
      `Standard 53' dry vans for general freight at ${DRY_VAN_RATE} a month, flat. No frills, no surprises: unlimited miles, month to month. Ideal for box goods, palletized freight, and general merchandise.`,
    specs: [
      "53' standard length",
      "Wabash bodies, DuraPlate composite sidewalls on select units",
      "Swing rear doors",
      "Unlimited miles, no mileage fees",
    ],
    useCases: ["General merchandise", "Palletized freight", "Box goods", "LTL and FTL loads"],
  },
];

const WHY_LIST = [
  `Flat monthly rates: reefers ${REEFER_RATE}, dry vans ${DRY_VAN_RATE}. Reefer engine hours and unlimited miles included`,
  "No mileage fees, no hour meter, no fuel surcharges, no admin fees",
  "Month to month with 30 days' notice. No multi-year lease, no fleet minimum",
  `Optional ${SERVICE_PLAN.name}, ${formatCents(SERVICE_PLAN.monthlyCents)}/month: ${servicePlanWork()}`,
  `${REEFER_UNIT} units on every reefer`,
  "Apply online in about ten minutes; most applications answered within 24 hours",
  "Pick up in Inwood, WV, right off I-81 at exit 5",
];

const column = "mx-auto max-w-[1200px] px-5";

/** Lettered head over a rule, then a dashed list. */
function Sheet({ title, items }: { title: string; items: readonly string[] }) {
  return (
    <div className="min-w-0">
      <h3 className="lettering border-b-[3px] border-maroon pb-1.5 text-[1.625rem]">{title}</h3>
      <DashList items={items} />
    </div>
  );
}

function DashList({ items }: { items: readonly string[] }) {
  return (
    <ul className="mt-1.5 text-[1.0625rem]">
      {items.map((line) => (
        <li key={line} className="flex gap-2.5 py-1.5 leading-snug">
          <span aria-hidden="true" className="mt-2.5 h-[3px] w-[18px] shrink-0 bg-rule" />
          {line}
        </li>
      ))}
    </ul>
  );
}

export default function ServicesPage() {
  usePageTitle(SERVICES_TITLE);
  return (
    <div className="flex min-h-screen flex-col">
      <Header />

      <main className="flex-1">
      <div className={`${column} pb-7 pt-7`}>
        <PageTitle
          className="mb-0"
          kicker="Equipment & Services"
          title="The right trailer for your load."
          lead={<>Reefers {REEFER_RATE} a month. Dry vans {DRY_VAN_RATE}. Flat. Reefer hours included. No mileage fees. No BS.</>}
          actions={TRAILER_TYPES.map(({ id, landing }) => (
            <Button key={id} asChild variant="outline"><a href={`#${id}`}>{landing.nav}</a></Button>
          ))}
        />
      </div>

      {/* Trailer types */}
      {TRAILER_TYPES.map(({ id, landing, photo, name, tagline, rate, rateNote, description, specs, useCases }, idx) => (
        <section key={id} id={id} className={`border-t-[5px] border-maroon ${idx % 2 === 0 ? "bg-secondary" : ""}`}>
          <div className={`${column} grid items-start gap-x-10 gap-y-6 pb-10 pt-7 ${idx % 2 === 0 ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]" : "lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]"}`}>
            <div className={`grid gap-4 sm:max-lg:grid-cols-2 ${idx % 2 === 1 ? "lg:order-2" : ""}`}>
              <figure className="flex flex-col bg-maroon p-1.5 sm:p-2">
                <div className="flex-1 bg-cream p-1 sm:p-[7px]">
                  <img src={photo.src} alt={photo.alt} loading="lazy" className="block aspect-[4/3] h-full w-full object-cover object-[50%_35%]" />
                </div>
                <figcaption className="lettering px-1 pb-1 pt-2.5 text-center text-[1.375rem] text-cream">{photo.caption}</figcaption>
              </figure>
              <PricePlate
                as="p"
                label={landing.nouns}
                price={rate}
                per="a month, flat"
                note={rateNote}
                action={<RentButton href={landing.path} size="xl" className="w-full">{landing.cta}</RentButton>}
              />
            </div>

            <div className="min-w-0">
              <p className="lettering text-[1.625rem] !leading-[1.1] text-heading">{name}</p>
              <h2 className="mt-1.5 text-[clamp(1.5rem,3.2vw,2.125rem)] leading-[1.15]">{tagline}</h2>
              <p className="mt-3 text-[1.0625rem] leading-relaxed">{description}</p>
              <div className="mt-6 grid gap-x-8 gap-y-6 sm:grid-cols-2">
                <Sheet title="Specifications" items={specs} />
                <Sheet title="Common Uses" items={useCases} />
              </div>
              <SectionLink href="/#trailers" className="mt-4 inline-flex min-h-11 items-center font-bold text-primary underline underline-offset-4 hover:decoration-2">
                Browse all available units
              </SectionLink>
            </div>
          </div>
        </section>
      ))}

      {/* Why Deluxe */}
      <section className="border-t-[5px] border-maroon bg-secondary">
        <div className={`${column} pb-10 pt-6`}>
          <SectionHeading title="One flat rate. One invoice. No surprises." />
          <div className="mx-auto max-w-3xl">
            <DashList items={WHY_LIST} />
            <div className="mt-5 flex flex-wrap gap-3">
              <Button asChild><SectionLink href="/#trailers">Browse Inventory</SectionLink></Button>
              <Button asChild variant="outline"><SectionLink href="/#contact">Contact Us</SectionLink></Button>
            </div>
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
                <span className="font-display tracking-normal">{formatCents(LIST_PRICE_CENTS[l.type])}</span> a month, {l.type === "reefer" ? "hours included" : "unlimited miles"}
              </p>
              <RentButton href={l.path} size="xl" className="min-h-[66px] w-full text-[2.125rem]">{l.cta}</RentButton>
            </div>
          ))}
        </div>
      </Band>
      </main>

      <Footer rule={false} />
    </div>
  );
}
