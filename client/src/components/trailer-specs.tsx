import { RateLine } from "@/components/brand";
import type { PublicTrailer } from "@shared/schema";
import { formatTypeLabel, formatPrice } from "@/lib/trailer-utils";
import { REEFER_UNIT, SERVICE_PLAN, formatCents, firstPaymentBreakdown, firstPaymentCents } from "@shared/pricing";

/** The unit's specification sheet, for the unit page and the quick view. Lines with nothing on file are left out. */
export default function TrailerSpecs({ trailer, as: Tag = "h3" }: { trailer: PublicTrailer; as?: "h2" | "h3" | "h4" }) {
  const isReefer = trailer.type === "reefer";
  const specs: [string, string | null | undefined][] = [
    ["Equipment", formatTypeLabel(trailer.type)],
    ["Year", trailer.year],
    ["Make", trailer.make],
    ["Model", trailer.model],
    ["Unit", trailer.unitNumber],
    ["VIN ending", trailer.vinLast6],
    ["Location", trailer.location],
    ["Monthly rate", `${formatPrice(trailer.priceMonthly)}/month`],
    ["Reefer unit", isReefer ? REEFER_UNIT : null],
    [
      "Reefer engine hours",
      isReefer ? (trailer.engineHourRate ? `${formatPrice(trailer.engineHourRate)}/hour` : "Included in the rate") : null,
    ],
    ["Mileage fees", "None"],
    [SERVICE_PLAN.name, `Optional, ${formatCents(SERVICE_PLAN.monthlyCents)}/month`],
    ["Security deposit", `${formatPrice(firstPaymentBreakdown({ monthlyRate: trailer.priceMonthly }).depositCents)}, refundable (one month)`],
    ["Due before pickup", `${formatPrice(firstPaymentCents({ monthlyRate: trailer.priceMonthly }))}: first month's rent plus deposit`],
  ];

  return (
    <div>
      <Tag className="lettering border-b-[3px] border-maroon pb-1.5 text-[1.625rem]">Specifications</Tag>
      <dl className="mt-1 text-[0.9375rem]">
        {specs
          .filter((row): row is [string, string] => !!row[1])
          .map(([label, value]) => (
            <RateLine key={label} label={label}>{value}</RateLine>
          ))}
      </dl>
    </div>
  );
}
