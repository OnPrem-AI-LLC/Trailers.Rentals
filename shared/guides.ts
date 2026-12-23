// Guide pages: longer answers to the searches Search Console shows the site
// being tried on ("refrigerated truck rental virginia", "how much does it cost
// to rent a reefer trailer"). The copy lives here so the server pre-render and
// the React page render the same sections.
//
// Every number comes from shared/pricing.ts. Distances are stated loosely
// ("about") and the yard is never described as being in Virginia: it is in
// Inwood, WV, five miles north of the state line at I-81 exit 5.

import { YARD } from "./constants";
import { FIRST_PAYMENT_RULE, firstPaymentBreakdown, LIST_PRICE_CENTS, RENTER_PAYS, REEFER_UNIT, SERVICE_PLAN, formatCents } from "./pricing";
import { BRAND } from "./seo";

export interface GuideSection {
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
  table?: { head: string[]; rows: string[][] };
}

export interface Guide {
  path: string;
  /** Footer and cross-link text. */
  nav: string;
  /** Short label above the h1. */
  eyebrow: string;
  title: string;
  description: string;
  h1: string;
  lead: string;
  sections: GuideSection[];
  /** FAQ ids shown on the page, in order (see shared/faq.ts). */
  faq: string[];
}

const RENT = LIST_PRICE_CENTS.reefer;
const RATE = formatCents(RENT);
const DEPOSIT = formatCents(firstPaymentBreakdown({ monthlyRate: RENT }).depositCents);
const PLAN = formatCents(SERVICE_PLAN.monthlyCents);
const YEAR = formatCents(RENT * 12);
const YEAR_WITH_PLAN = formatCents((RENT + SERVICE_PLAN.monthlyCents) * 12);
const SUFFIX = `| ${BRAND}`;

export const VIRGINIA_GUIDE: Guide = {
  path: "/reefer-trailer-rental-virginia",
  nav: "Reefer rental for Virginia",
  eyebrow: "Virginia · I-81 · 5 miles past the state line",
  title: `Reefer Trailer Rental for Virginia Carriers | ${RATE}/mo Flat, Pickup on I-81 ${SUFFIX}`,
  description: `Refrigerated trailer rental for Virginia carriers: ${RATE} a month flat with reefer engine hours and unlimited miles included. Pick up in ${YARD.cityState}, five miles north of the Virginia line on I-81, about 20 minutes from Winchester.`,
  h1: "Reefer trailer rental for Virginia carriers",
  lead: `${BRAND} rents refrigerated trailers month to month for ${RATE}, flat, with the reefer engine hours and unlimited miles included. Our yard is in ${YARD.cityState}, at I-81 exit 5: five miles north of the Virginia line, so a Virginia carrier is one short trip up the interstate from a reefer.`,
  sections: [
    {
      heading: "Five miles north of the Virginia line",
      paragraphs: [
        `The yard sits ${YARD.landmark}. West Virginia numbers its I-81 exits from the Virginia border, so exit 5 is five miles past the state line. You make the trip once to pick up; after that the trailer goes where your freight goes, with unlimited miles.`,
        "Rough drive times to the yard:",
      ],
      bullets: [
        "Winchester: about 20 minutes",
        "Front Royal: about 40 minutes",
        "Leesburg: about an hour",
        "Manassas and Northern Virginia: about an hour and a quarter",
        "Harrisonburg: about an hour and a quarter",
        "Richmond: about two and a half hours",
        "Roanoke: about three hours",
      ],
    },
    {
      heading: "What a Virginia carrier pays",
      paragraphs: [
        `${RATE} a month for the trailer. That number is the invoice: no mileage charge, no reefer engine-hour charge, no setup or admin fee, no fuel surcharge. ${FIRST_PAYMENT_RULE} If you want tires, brakes and reefer engine oil changes handled, the optional ${SERVICE_PLAN.name} is ${PLAN} a month.`,
        "It is month to month with 30 days' notice to end, and there is no fleet minimum. One truck is enough.",
      ],
    },
    {
      heading: "A reefer trailer, not a refrigerated truck",
      paragraphs: [
        `These are full-size refrigerated semi-trailers that hook to a tractor, each running a ${REEFER_UNIT} unit. They suit carriers and owner-operators hauling produce, meat, dairy and frozen freight, including power-only operators who want their own trailer.`,
        "If you need a refrigerated box truck or a small tow-behind cooler trailer for an event, that is a different rental and we don't offer it.",
      ],
    },
    {
      heading: "How it works from Virginia",
      bullets: [
        "Pick a reefer below and apply online. It takes about ten minutes and needs an active DOT number.",
        "Most applications are answered within 24 hours.",
        "Sign the rental agreement and pay online.",
        "Drive up I-81 to exit 5 and pick up, Monday through Friday, 8am to 5pm.",
      ],
    },
  ],
  faq: ["virginia", "truck-or-trailer", "reefer-cost", "month-to-month", "engine-hours", "service-plan", "apply"],
};

export const COST_GUIDE: Guide = {
  path: "/reefer-trailer-rental-cost",
  nav: "What a reefer rental costs",
  eyebrow: "Price guide · reefer trailers",
  title: `How Much Does It Cost to Rent a Reefer Trailer? ${RATE}/mo, Everything Counted ${SUFFIX}`,
  description: `What it costs to rent a reefer trailer: the monthly rate, the charges many leases add on top (engine hours, mileage, fees), and the full bill at ${BRAND}: ${RATE} a month flat with hours and miles included.`,
  h1: "How much does it cost to rent a reefer trailer?",
  lead: `At ${BRAND} a reefer trailer rents for ${RATE} a month, flat, with the reefer engine hours and unlimited miles included. Elsewhere the advertised rate is often only part of the bill, so the useful question is what gets added to it.`,
  sections: [
    {
      heading: "The whole bill here",
      table: {
        head: ["Item", "Cost"],
        rows: [
          ["Monthly rent, reefer trailer", `${RATE}`],
          ["Reefer engine hours", "Included, no allowance and no meter charge"],
          ["Mileage", "Unlimited, no charge"],
          ["Setup, origination or admin fees", "None"],
          ["Fuel surcharge", "None"],
          ["Security deposit", `One month's rent, ${DEPOSIT}, refundable`],
          [`${SERVICE_PLAN.name}, optional`, `${PLAN} a month: tires, brakes, reefer engine oil changes`],
          ["Term", "Month to month, 30 days' notice to end"],
        ],
      },
    },
    {
      heading: "What goes into a reefer rental bill",
      paragraphs: ["Whoever you rent from, the cost is made of the same pieces. Ask about each one before you sign."],
      bullets: [
        "Base rent: the weekly or monthly rate in the ad.",
        "Reefer engine hours: many lessors meter the refrigeration unit and bill each hour it runs, on top of rent. A load that runs continuous for a week adds up fast.",
        "Mileage: some leases bill per mile or cap the miles.",
        "Maintenance: under most trailer leases, tires and brakes are the renter's cost.",
        "Fees: setup, origination, admin and fuel surcharges.",
        "Deposit: usually one to two months of rent, held until the trailer comes back.",
        "Yours either way: reefer fuel and insurance on the trailer.",
      ],
    },
    {
      heading: "What the market advertises",
      paragraphs: [
        "Advertised rates for 53-foot reefer trailers that we saw in November 2026 ran from roughly $350 to $500 a week, or about $1,400 to $2,000 a month. Those are base rates. Whether engine hours, miles and maintenance are inside that number is what separates a cheap rental from an expensive one.",
      ],
    },
    {
      heading: "A year, worked out",
      paragraphs: [
        `Twelve months at ${RATE} is ${YEAR}. With the ${SERVICE_PLAN.name} it is ${YEAR_WITH_PLAN}. Neither figure moves with the hour meter or the odometer, so you can price a lane before you run it.`,
        `What you still pay: ${RENTER_PAYS}`,
      ],
    },
  ],
  faq: ["reefer-cost", "engine-hours", "mileage", "service-plan", "upfront", "month-to-month", "dry-vans"],
};

export const GUIDE_LIST: Guide[] = [VIRGINIA_GUIDE, COST_GUIDE];

export function guideForPath(pathname: string): Guide | undefined {
  const clean = pathname.replace(/\/+$/, "") || "/";
  return GUIDE_LIST.find((g) => g.path === clean);
}
