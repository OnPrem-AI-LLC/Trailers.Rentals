import { firstPaymentCents, firstPaymentLines, formatCents, type PricedRental } from "@shared/pricing";

/** The first payment line by line, with its total, wherever a page shows it. */
export default function FirstPaymentLines({ rental, totalLabel }: { rental: PricedRental; totalLabel: string }) {
  return (
    <div className="space-y-2 text-sm">
      {firstPaymentLines(rental).map((line) => (
        <div key={line.key} className="flex justify-between gap-4">
          <span className="text-muted-foreground">{line.label}</span>
          <span>{formatCents(line.cents)}</span>
        </div>
      ))}
      <div className="border-t border-border pt-2 flex justify-between gap-4 font-bold text-foreground">
        <span>{totalLabel}</span>
        <span className="text-primary">{formatCents(firstPaymentCents(rental))}</span>
      </div>
    </div>
  );
}
