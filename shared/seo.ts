// Search copy shared by the server pre-render (server/seo.ts) and the React
// pages, so the title a crawler indexes and the page a person lands on say the
// same thing.
//
// What people type: "rent a reefer", "reefer trailer rental", "rent a dry
// van", "dry van rental near me", usually with a town. The yard is in Inwood,
// WV; Martinsburg is the city it sits beside and the one that gets searched,
// so copy names both, and the I-81 corridor towns renters drive in from.

import { YARD } from "./constants";
import { LIST_PRICE_CENTS, REEFER_UNIT, REEFER_UNIT_NOTE, SERVICE_PLAN, formatCents, ratesPhrase, servicePlanWork } from "./pricing";
import type { ListedRate, RentableType } from "./pricing";
import { formatPrice } from "./trailer-format";

export const BRAND = "Deluxe Logistics";

// The city searchers use for this yard.
export const MARKET = { city: "Martinsburg", state: "WV", cityState: "Martinsburg, WV" } as const;

// "Inwood, WV, just off I-81 at exit 5 south of Martinsburg"
export const WHERE = `${YARD.cityState}, ${YARD.landmark} south of ${MARKET.city}`;

// Where renters come from. Named on the site and in the LocalBusiness
// areaServed, so a search from any of these towns finds a yard that is a
// short drive away. Order: nearest first, then along I-81 in each direction.
export const SERVICE_AREA = {
  states: [
    { name: "West Virginia", abbr: "WV" },
    { name: "Virginia", abbr: "VA" },
    { name: "Maryland", abbr: "MD" },
    { name: "Pennsylvania", abbr: "PA" },
  ],
  towns: [
    { name: "Martinsburg", state: "WV" },
    { name: "Inwood", state: "WV" },
    { name: "Charles Town", state: "WV" },
    { name: "Hedgesville", state: "WV" },
    { name: "Winchester", state: "VA" },
    { name: "Front Royal", state: "VA" },
    { name: "Leesburg", state: "VA" },
    { name: "Harrisonburg", state: "VA" },
    { name: "Hagerstown", state: "MD" },
    { name: "Frederick", state: "MD" },
    { name: "Chambersburg", state: "PA" },
    { name: "Carlisle", state: "PA" },
  ],
  summary:
    "Our yard is in Inwood, WV, just off I-81 at exit 5, about 8 miles south of Martinsburg: under an hour from Winchester, Hagerstown and Frederick, and an easy drive from Chambersburg, Harrisonburg and Northern Virginia. The trailer then goes wherever your loads go, with unlimited miles across the lower 48.",
} as const;

export function townList(): string {
  return SERVICE_AREA.towns.map((t) => `${t.name}, ${t.state}`).join(" · ");
}

// ── Home page copy ─────────────────────────────────────────────────────
//
// The headings, lead and steps of the home page. client/src/pages/home.tsx
// and homeBody() in server/seo.ts both print these, so a crawler reads the
// headings a person sees. `sign` and `line` are the painted sign over it all;
// the H1 is homeH1(), the sentence under the sign.

export const HOME = {
  sign: "Trailers for rent",
  line: "By the month. No fleet minimum.",
  lead: `Reefer trailer and dry van rentals from our yard in ${YARD.cityState}, just off I-81 south of ${MARKET.city}. The price on the listing is the price on the invoice.`,
  headings: {
    units: "Pick your trailer",
    how: "How renting works",
    rate: "What the rate covers",
    areas: "Trailer rentals for the I-81 corridor",
    faq: "Frequently asked questions",
  },
  steps: [
    { title: "Pick your trailer", detail: "Choose a unit from the yard, reefer or dry van." },
    {
      title: "Apply online",
      detail:
        "About ten minutes: company and contact details, DOT number (MC if you have one), intended use. Applicants must be 18 or older. Applications are typically reviewed within 24 hours.",
    },
    {
      title: "Sign, pay, pick up",
      detail: `Sign the rental agreement online, pay the first month's rent and a one-month refundable deposit, and pick up at our yard in ${YARD.cityState}, ${YARD.landmark}.`,
    },
  ],
} as const;

/** "Rent a reefer or dry van in Martinsburg, WV. Reefers $1,790 a month, dry vans $1,390, reefer hours included." */
export function homeH1(rates: ListedRate[]): string {
  const phrase = ratesPhrase(rates);
  return `Rent a reefer or dry van in ${MARKET.cityState}. ${phrase ? `${phrase}, reefer hours included.` : "Flat monthly rates, reefer hours included."}`;
}

// ── Page titles ────────────────────────────────────────────────────────

const SUFFIX = `| ${BRAND}`;

function titleCase(s: string): string {
  return s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

// "Reefer & Dry Van Trailer Rentals in Martinsburg, WV | Reefers $1,790/mo, Dry Vans $1,390/mo, Hours Included | Deluxe Logistics"
export function homeTitle(rates: ListedRate[]): string {
  const offer = rates.length
    ? `${rates.map((r) => `${titleCase(r.plural)} ${formatPrice(r.cents)}/mo`).join(", ")}, Hours Included`
    : "Flat Monthly Rate, Reefer Hours Included";
  return `Reefer & Dry Van Trailer Rentals in ${MARKET.cityState} | ${offer} ${SUFFIX}`;
}

// "2020 Utility 3000R Reefer Trailer for Rent in Martinsburg, WV | $1,790/mo | Deluxe Logistics"
export function trailerTitle(name: string, priceMonthly: number): string {
  const noun = /trailer$/i.test(name) ? name : `${name} Trailer`;
  return `${noun} for Rent in ${MARKET.cityState} | ${formatPrice(priceMonthly)}/mo ${SUFFIX}`;
}

export const SERVICES_TITLE = `Reefer & Dry Van Rental Equipment and Services in ${MARKET.cityState} ${SUFFIX}`;

// ── Public pages with a head but no pre-rendered body ────────────────────
//
// These belong in search under their own name, so each has its own title,
// description and canonical. (Before, every page the server did not
// pre-render carried the home page's title and a canonical pointing at "/".)

export interface PageHead {
  path: string;
  title: string;
  description: string;
}

export const JOBS_PAGE: PageHead = {
  path: "/jobs",
  title: `Class A CDL Truck Driver Jobs ${SUFFIX}`,
  description: `${BRAND} is hiring professional Class A CDL drivers. See open positions, requirements and what we offer, and apply online.`,
};

export const LEGAL_PAGE: PageHead = {
  path: "/legal",
  title: `Legal Notices ${SUFFIX}`,
  description: `Who operates trailers.rentals, how to reach ${BRAND}, and how to report copyright infringement.`,
};

export const HEAD_ONLY_PAGES: PageHead[] = [JOBS_PAGE, LEGAL_PAGE];

// ── Pages kept out of search ───────────────────────────────────────────
//
// Application forms, sign-in, dashboards, token links and unknown paths are
// not search results. The server marks them noindex and titles them from
// this list. They stay crawlable on purpose: a crawler has to fetch a page to
// see its noindex, so robots.txt must not block them.

const PRIVATE_TITLES: [RegExp, string][] = [
  [/^\/apply\//, "Apply to Rent a Trailer"],
  [/^\/applications\//, "Your Rental Application"],
  [/^\/login$/, "Renter Login"],
  [/^\/(signup|register)(\/|$)/, "Create an Account"],
  [/^\/(forgot|reset)-password(\/|$)/, "Reset Your Password"],
  [/^\/verify-email\//, "Confirm Your Email"],
  [/^\/dashboard(\/|$)/, "Renter Dashboard"],
  [/^\/agreement\//, "Rental Agreement"],
  [/^\/pickup\//, "Pickup Confirmation"],
  [/^\/return\//, "Return Confirmation"],
  [/^\/admin(\/|$)/, "Admin"],
  [/^\/trailers\//, "Trailer Not Listed"],
];

function cleanPath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

export function privateTitle(pathname: string): string {
  const path = cleanPath(pathname);
  const hit = PRIVATE_TITLES.find(([re]) => re.test(path));
  return hit ? `${hit[1]} ${SUFFIX}` : BRAND;
}

/**
 * The tab title for a path whose page does not set its own: the head-only
 * public pages and everything kept out of search. Null for the pages that
 * title themselves from live data (home, landing pages, services, a unit).
 */
export function staticTitleForPath(pathname: string): string | null {
  const path = cleanPath(pathname);
  const headOnly = HEAD_ONLY_PAGES.find((p) => p.path === path);
  if (headOnly) return headOnly.title;
  if (path === "/" || path === "/services" || /^\/trailers\//.test(path)) return null;
  if (landingForPath(path)) return null;
  return privateTitle(path);
}

// ── Landing pages: one per trailer type ─────────────────────────────────

export interface Landing {
  type: RentableType;
  path: string;
  /** Header and footer link text. */
  nav: string;
  /** Short verb phrase for buttons and cross-links: "Rent a reefer". */
  cta: string;
  title: string;
  description: string;
  h1: string;
  lead: string;
  /** Paragraphs under the units list. */
  body: string[];
  /** "Who rents <type>s from us" bullets. */
  renters: string[];
  /** Spec bullets, all verifiable from the fleet. */
  specs: string[];
  /** How to describe the Service Plan for this type. */
  plan: string;
  /** Lower-case nouns for sentences: "reefer" / "dry van", "reefers" / "dry vans". */
  noun: string;
  nouns: string;
  /** FAQ ids shown on the page, in order (see shared/faq.ts). */
  faq: string[];
}

const REEFER_RATE = formatCents(LIST_PRICE_CENTS.reefer);
const DRY_VAN_RATE = formatCents(LIST_PRICE_CENTS.dry_van);
const PLAN_RATE = formatCents(SERVICE_PLAN.monthlyCents);

export const LANDINGS: Record<RentableType, Landing> = {
  reefer: {
    type: "reefer",
    path: "/reefer-rental",
    nav: "Reefers",
    cta: "Rent a reefer",
    noun: "reefer",
    nouns: "reefers",
    title: `Rent a Reefer Trailer in ${MARKET.cityState} | ${REEFER_RATE}/mo, Engine Hours Included ${SUFFIX}`,
    description: `Reefer trailer rental in ${MARKET.cityState}, off I-81: rent a refrigerated trailer month to month for ${REEFER_RATE} flat, reefer engine hours and unlimited miles included. ${REEFER_UNIT} units on every reefer. Apply online, pick up in ${YARD.cityState}.`,
    h1: `Rent a reefer trailer in ${MARKET.cityState}`,
    lead: `${BRAND} rents refrigerated trailers to carriers and owner-operators from our yard in ${WHERE}. Rent a reefer by the month for ${REEFER_RATE}, with the reefer engine hours and unlimited miles included, and give it back with 30 days' notice.`,
    body: [
      `Every reefer on the lot runs a ${REEFER_UNIT} unit, ${REEFER_UNIT_NOTE.replace(/\.$/, "")}. Run it continuous or cycle, as the load needs: there is no hour allowance and no meter charge, so a long haul of frozen costs the same as a short run of produce.`,
      `Most reefer leases bill the rent and then meter the rest: engine hours, miles, fees. Ours doesn't. The price on the listing is the price on the invoice, and the refundable deposit is one month's rent.`,
    ],
    renters: [
      "Carriers hauling produce, meat, dairy and frozen out of the Shenandoah Valley and the Eastern Panhandle",
      "Power-only operators who want off the broker's trailer and onto their own reefer loads",
      "New authorities that aren't ready to buy a reefer yet",
      "Fleets that need one more reefer for a busy stretch, or while a unit is down for repair",
    ],
    specs: [
      `${REEFER_UNIT} reefer unit on every trailer`,
      "Reefer engine hours included in the monthly rate",
      "Utility 3000R, Hyundai and Wabash reefer trailers",
      "Roll-up or swing rear doors",
      "Unlimited miles, no mileage fees",
    ],
    plan: `Optional ${SERVICE_PLAN.name}, ${PLAN_RATE}/month: ${servicePlanWork("reefer")}. Add it when you apply; it's billed with the rent.`,
    faq: ["rates", "reefer-cost", "month-to-month", "engine-hours", "reefer-units", "service-plan", "upfront", "where"],
  },
  dry_van: {
    type: "dry_van",
    path: "/dry-van-rental",
    nav: "Dry Vans",
    cta: "Rent a dry van",
    noun: "dry van",
    nouns: "dry vans",
    title: `Rent a Dry Van Trailer in ${MARKET.cityState} | ${DRY_VAN_RATE}/mo Flat, Unlimited Miles ${SUFFIX}`,
    description: `Dry van trailer rental in ${MARKET.cityState}, off I-81: rent a 53-foot dry van month to month for ${DRY_VAN_RATE} flat with unlimited miles and no hidden fees. Apply online, pick up in ${YARD.cityState}.`,
    h1: `Rent a dry van trailer in ${MARKET.cityState}`,
    lead: `${BRAND} rents 53-foot dry vans to carriers and owner-operators from our yard in ${WHERE}. Rent a dry van by the month for ${DRY_VAN_RATE}, flat, with unlimited miles, and give it back with 30 days' notice.`,
    body: [
      "General freight, palletized loads, box goods, LTL and FTL: a standard 53-foot van with swing rear doors, from a yard a few minutes off the interstate.",
      "No mileage fees, no setup or admin fees, no fuel surcharge, no multi-year commitment. The price on the listing is the price on the invoice, and the refundable deposit is one month's rent.",
    ],
    renters: [
      "Power-only operators who want to stop paying for the broker's trailer",
      "New authorities taking their first direct loads without buying a trailer",
      "Carriers adding a van for a contract, a season or a busy stretch",
      "Fleets covering a trailer that is down for repair",
    ],
    specs: [
      "53-foot standard length",
      "Wabash dry vans, DuraPlate composite sidewalls on select units",
      "Swing rear doors",
      "Unlimited miles, no mileage fees",
    ],
    plan: `Optional ${SERVICE_PLAN.name}, ${PLAN_RATE}/month: ${servicePlanWork("dry_van")}. Add it when you apply; it's billed with the rent.`,
    faq: ["rates", "dry-vans", "month-to-month", "mileage", "service-plan", "upfront", "where"],
  },
};

export const LANDING_LIST: Landing[] = [LANDINGS.reefer, LANDINGS.dry_van];

export function landingForPath(pathname: string): Landing | undefined {
  const clean = pathname.replace(/\/+$/, "") || "/";
  return LANDING_LIST.find((l) => l.path === clean);
}
