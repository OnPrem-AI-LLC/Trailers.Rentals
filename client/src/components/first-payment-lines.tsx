import { RESERVE_CREDIT_LABEL, firstPaymentDueCents, firstPaymentLines, formatCents, reserveCreditCents, type PricedRental } from "@shared/pricing";
import { RateLine } from "@/components/brand";

/** The first payment line by line, with its total, wherever a page shows it. */
export default function FirstPaymentLines({ rental, totalLabel }: { rental: PricedRental; totalLabel: string }) {
  return (
    <dl className="text-base">
      {firstPaymentLines(rental).map((line) => (
        <RateLine key={line.key} label={line.label}>{formatCents(line.cents)}</RateLine>
      ))}
      {reserveCreditCents(rental) > 0 && <RateLine label={RESERVE_CREDIT_LABEL}>-{formatCents(reserveCreditCents(rental))}</RateLine>}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 border-t-[3px] border-maroon pt-2">
        <dt className="lettering text-2xl text-heading">{totalLabel}</dt>
        <dd className="ml-auto font-display text-3xl">{formatCents(firstPaymentDueCents(rental))}</dd>
      </div>
    </dl>
  );
}
