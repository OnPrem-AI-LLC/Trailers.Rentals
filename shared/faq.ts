// The FAQ shown on the home page and, by id, on the landing pages. The server
// emits the same entries as FAQPage JSON-LD, so the structured data can never
// say something the page doesn't. Questions are worded the way people search
// ("how much does it cost to rent a reefer trailer"), because that is the
// query a page has to match.
import { YARD } from "./constants";
import { FIRST_PAYMENT_RULE, LIST_PRICE_CENTS, REFUND_RULE, RESERVE_FEE_CENTS, RESERVE_RULE, REEFER_UNIT, REEFER_UNIT_NOTE, SERVICE_PLAN, formatCents, renterPays, servicePlanWork } from "./pricing";
import { FIRST_PERIOD_RULE } from "./renewal";
import { BRAND, MARKET } from "./seo";

export interface FaqEntry {
  id: string;
  q: string;
  a: string;
  /** Shown only on the pages that ask for it by id, not in the home page list. */
  extra?: boolean;
}

const PLAN_PRICE = formatCents(SERVICE_PLAN.monthlyCents);
const REEFER_RATE = formatCents(LIST_PRICE_CENTS.reefer);
const DRY_VAN_RATE = formatCents(LIST_PRICE_CENTS.dry_van);

const ALL_FAQ: FaqEntry[] = [
  {
    id: "rates",
    q: "What are the monthly rates?",
    a: `Reefers are ${REEFER_RATE} a month and dry vans are ${DRY_VAN_RATE} a month, flat. Each listing shows its rate, and that number is the number on the invoice: no mileage fees, no reefer engine-hour charges, no setup or admin fees.`,
  },
  {
    id: "reefer-cost",
    q: "How much does it cost to rent a reefer trailer?",
    a: `${REEFER_RATE} a month at ${BRAND}, flat, with reefer engine hours and unlimited miles included. ${FIRST_PAYMENT_RULE} There are no mileage, hour-meter, setup or admin charges, so the monthly cost is the monthly cost.`,
  },
  {
    id: "dry-vans",
    q: "Do you rent dry vans?",
    a: `Yes. 53-foot dry vans rent for ${DRY_VAN_RATE} a month, flat, with unlimited miles, month to month, from the same yard in ${YARD.cityState}.`,
  },
  {
    id: "month-to-month",
    q: "Can I rent a reefer or dry van month to month?",
    a: "Yes. Every rental is month to month with 30 days' notice to end. There is no 12-month lease and no fleet minimum: one truck is enough. Rent a trailer for a season, a contract or a breakdown and give it back when you're done.",
  },
  {
    id: "includes",
    q: "What does the monthly rate include?",
    a: "The trailer, unlimited miles and, on a reefer, the engine hours. The rate is month to month with 30 days' notice to end, and there is no fleet minimum.",
  },
  {
    id: "mileage",
    q: "Are there mileage fees?",
    a: "No. Every unit rents at a flat monthly rate with no mileage charges. Drive as far as your loads take you.",
  },
  {
    id: "engine-hours",
    q: "How are reefer engine hours handled?",
    a: "They're included. There is no hour allowance and no meter charge, so run the unit the way the load needs. Dry vans have no reefer unit, so nothing to meter.",
  },
  {
    id: "service-plan",
    q: `What does the ${PLAN_PRICE}/month ${SERVICE_PLAN.name} cover?`,
    a: `Regular maintenance on your rental: ${servicePlanWork()}, for normal wear. It's optional. Add it when you apply and it's billed with your rent. Without it, routine maintenance is yours, as under any trailer lease. ${SERVICE_PLAN.scope}`,
  },
  {
    id: "still-pay",
    q: "What do I still pay for?",
    a: renterPays(),
  },
  {
    id: "reefer-units",
    q: "What reefer units are on the trailers?",
    a: `Every refrigerated trailer runs a ${REEFER_UNIT} unit. ${REEFER_UNIT_NOTE}`,
  },
  {
    id: "upfront",
    q: "What does a rental cost up front?",
    a: `${FIRST_PAYMENT_RULE} You pay it online after you are approved and sign the agreement, before pickup. If you add the ${SERVICE_PLAN.name}, its first month is due at the same time. ${FIRST_PERIOD_RULE} Applying is free.`,
  },
  {
    id: "reserve",
    q: "Can I reserve a trailer before I pay in full?",
    a: `Yes. ${RESERVE_RULE}`,
  },
  {
    id: "cancel-before-pickup",
    q: "What if I cancel before I pick up the trailer?",
    a: `${REFUND_RULE} If you started with the ${formatCents(RESERVE_FEE_CENTS)} reserve fee, that fee is kept and the rest is refunded.`,
  },
  {
    id: "apply",
    q: "What do I need to apply?",
    a: "An active DOT number (plus your MC number if you have one), your company and contact details, and you must be 18 or older. Applications are typically reviewed within 24 hours.",
  },
  {
    id: "where",
    q: `Where can I rent a reefer or dry van near ${MARKET.cityState}?`,
    a: `At our yard in ${YARD.cityState}, ${YARD.landmark}, about 8 miles south of ${MARKET.city} and under an hour from Winchester, VA, Hagerstown, MD and Frederick, MD. Pickup is Monday through Friday, 8am to 5pm, coordinated online once your rental agreement is signed.`,
  },
  {
    id: "virginia",
    extra: true,
    q: "Do you rent reefer trailers to carriers in Virginia?",
    a: `Yes. Our yard is in ${YARD.cityState}, at I-81 exit 5, five miles north of the Virginia line and about 20 minutes from Winchester. Virginia carriers apply online, pick up there once, and run the trailer wherever the freight goes with unlimited miles.`,
  },
  {
    id: "truck-or-trailer",
    extra: true,
    q: "Is this a refrigerated truck or a refrigerated trailer?",
    a: "A trailer. We rent full-size refrigerated semi-trailers that hook to a tractor. We don't rent refrigerated box trucks or small tow-behind cooler trailers.",
  },
];

/** The home page list (also its FAQPage JSON-LD). */
export const FAQ: FaqEntry[] = ALL_FAQ.filter((f) => !f.extra);

/** The entries for a list of ids, in that order; unknown ids are skipped. */
export function faqById(ids: readonly string[]): FaqEntry[] {
  return ids.map((id) => ALL_FAQ.find((f) => f.id === id)).filter((f): f is FaqEntry => !!f);
}
