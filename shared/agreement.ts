/**
 * The terms of the rental agreement. The signing page and the signed copy both
 * print this list, so the copy on file is word for word what the renter read.
 */

import { COMPANY, YARD } from "./constants";
import { LATE_FEE_RULE, REFUND_CLAUSE, RESERVE_CLAUSE, SERVICE_PLAN, agreementPaymentTerms, formatCents, monthlyTotalCents, servicePlanCents, servicePlanWork, type AgreementPricing } from "./pricing";
import { engineHoursIncluded } from "./trailer-format";

/**
 * The wording below and in the payment terms of shared/pricing.ts. Printed on the
 * signed copy and logged with the signature; change it together with the wording.
 */
export const AGREEMENT_TERMS_VERSION = "2026-12-23";

export interface AgreementClause {
  title: string;
  text: string;
}

export function agreementClauses(
  rental: AgreementPricing,
  trailer: { type: string; engineHourRate?: number | null } | null | undefined,
): AgreementClause[] {
  const plan = servicePlanCents(rental);
  const hours = engineHoursIncluded(trailer)
    ? " Reefer engine hours are included: no hour allowance and no hour charges."
    : trailer?.engineHourRate
      ? ` Reefer engine hours are billed at $${(trailer.engineHourRate / 100).toFixed(2)} per hour, as listed on the unit.`
      : "";
  return [
    {
      title: "Rental term",
      text: "This Agreement is for a month-to-month trailer rental commencing on the pickup date. The first payment covers the first thirty (30) days from the pickup date. Either party may terminate with thirty (30) days written notice.",
    },
    {
      title: "Rental rate & payment",
      text: `Lessee agrees to pay ${formatCents(rental.monthlyRate)}/month`
        + (plan > 0 ? ` plus ${formatCents(plan)}/month for the optional ${SERVICE_PLAN.name} (${formatCents(monthlyTotalCents(rental))}/month in total), billed together` : "")
        + `. ${agreementPaymentTerms(rental)} ${LATE_FEE_RULE}`,
    },
    { title: "Cancellation before pickup", text: REFUND_CLAUSE },
    ...(rental.depositPaid ? [] : [{ title: "Reserving the equipment", text: RESERVE_CLAUSE }]),
    {
      title: "No mileage fees, no hidden fees",
      text: `There are NO mileage fees, NO per-mile charges, and NO hidden fees.${hours} The monthly rate stated above${plan > 0 ? ` together with the ${SERVICE_PLAN.name} fee` : ""} is the complete recurring charge.`,
    },
    {
      title: "Insurance",
      text: `Lessee shall maintain commercial auto liability insurance with minimum $1,000,000 per occurrence, naming ${COMPANY.name} as an additional insured. Current COI must be on file prior to pickup and kept current throughout the term.`,
    },
    {
      title: "Care & maintenance",
      text: plan > 0
        ? `Under the ${SERVICE_PLAN.name}, for the monthly fee stated above, Lessor provides regular maintenance for normal wear: ${servicePlanWork(trailer?.type)}. Lessee shall keep the equipment in good working order, perform daily pre-trip inspections, make no alterations without written consent, and notify Lessor of any damage or mechanical issue within 24 hours. Damage from accidents, road hazards or misuse is repaired at Lessee's cost.`
        : "Lessee shall maintain the equipment in good working order and shall not make alterations without written consent. Lessee is responsible for routine maintenance and shall promptly notify Lessor of any damage or mechanical issues within 24 hours.",
    },
    {
      title: "Authorized use",
      text: "Equipment shall be used only for lawful purposes and within the scope of Lessee's operating authority. Lessee shall comply with all FMCSA and applicable regulations. Subleasing without written permission is strictly prohibited.",
    },
    {
      title: "Return of equipment",
      text: `Upon termination, Lessee shall return equipment to Lessor's yard at ${YARD.fullAddress}, ${YARD.landmark}, in the same condition received, normal wear and tear excepted. Lessee is responsible for all repair costs beyond normal wear and tear.`,
    },
    {
      title: "Indemnification",
      text: `Lessee shall indemnify, defend, and hold harmless ${COMPANY.name} from any claims, damages, losses, or liabilities arising out of Lessee's use of the equipment.`,
    },
    {
      title: "Default",
      text: "If Lessee fails to make any payment when due, or breaches any provision of this Agreement, Lessor may terminate and repossess the equipment without prior notice.",
    },
    {
      title: "Governing law",
      text: "This Agreement shall be governed by the laws of the State of West Virginia. Disputes shall be resolved in Berkeley County, WV courts.",
    },
    {
      title: "Entire agreement",
      text: "This Agreement constitutes the entire agreement between the parties and supersedes all prior negotiations or agreements. Modifications must be in writing and signed by both parties.",
    },
  ];
}
