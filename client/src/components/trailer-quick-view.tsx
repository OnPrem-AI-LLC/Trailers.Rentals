import { Link } from "wouter";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import TrailerGallery from "@/components/trailer-gallery";
import { RateLine, RentButton, UnitTag } from "@/components/brand";
import type { PublicTrailer } from "@shared/schema";
import { formatTypeLabel, formatTrailerName, formatPrice } from "@/lib/trailer-utils";
import { formatTrailerAlt } from "@shared/trailer-format";
import { REEFER_UNIT, SERVICE_PLAN, formatCents, firstPaymentBreakdown, firstPaymentCents } from "@shared/pricing";

interface TrailerQuickViewProps {
  trailer: PublicTrailer | null;
  onClose: () => void;
}

// Expanded unit details in a dialog, opened by clicking a card on the home
// page. The full page at /trailers/:id stays the shareable, crawlable version.
export default function TrailerQuickView({ trailer, onClose }: TrailerQuickViewProps) {
  return (
    <Dialog open={trailer !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      {trailer && <QuickViewBody trailer={trailer} />}
    </Dialog>
  );
}

function QuickViewBody({ trailer }: { trailer: PublicTrailer }) {
  const name = formatTrailerName(trailer);
  const isReefer = trailer.type === "reefer";
  const specLine = [
    trailer.unitNumber ? `Unit ${trailer.unitNumber}` : null,
    trailer.vinLast6 ? `VIN ending ${trailer.vinLast6}` : null,
    trailer.location,
  ]
    .filter(Boolean)
    .join(" · ");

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
    <DialogContent className="max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-4xl gap-0 overflow-y-auto p-0">
      <div className="grid min-w-0 md:grid-cols-[1.1fr_1fr]">
        <div className="min-w-0 border-b border-maroon bg-secondary p-4 md:border-b-0 md:border-r md:p-5">
          <TrailerGallery key={trailer.id} photos={trailer.photos} name={formatTrailerAlt(trailer)} type={trailer.type} />
        </div>

        <div className="min-w-0 space-y-5 p-4 md:p-6">
          <DialogHeader className="flex-row items-start gap-3 space-y-0 pr-8 text-left">
            <UnitTag unit={trailer.unitNumber} />
            <div className="min-w-0">
              <DialogTitle className="font-label text-[2rem] font-normal leading-[1.05] tracking-[0.02em]">{name}</DialogTitle>
              {specLine ? (
                <DialogDescription className="mt-1 text-sm">{specLine}</DialogDescription>
              ) : (
                <DialogDescription className="sr-only">Unit details</DialogDescription>
              )}
            </div>
          </DialogHeader>

          <div className="border-y border-maroon py-3">
            <p className="font-display text-[2.75rem] leading-tight">
              {formatPrice(trailer.priceMonthly)} <span className="font-label text-[1.75rem] text-heading">a month</span>
            </p>
            {isReefer && (
              <p className="font-semibold">
                {trailer.engineHourRate
                  ? `+ ${formatPrice(trailer.engineHourRate)} per reefer engine hour (billed separately)`
                  : "Reefer engine hours included"}
              </p>
            )}
            <p className="mt-1 text-sm text-muted-foreground">
              No mileage fees · {isReefer ? "Engine hours included" : "No hidden fees"} · Optional {formatCents(SERVICE_PLAN.monthlyCents)}/mo {SERVICE_PLAN.name.toLowerCase()} · Refundable deposit: one month's rent
            </p>
            <RentButton href={`/apply/${trailer.id}`} size="xl" className="mt-3 w-full">Rent this trailer</RentButton>
            <p className="mt-2 text-center text-sm text-muted-foreground">Application typically reviewed within 24 hours</p>
          </div>

          {trailer.description && <p className="leading-relaxed">{trailer.description}</p>}

          <div>
            <h4 className="lettering border-b-[3px] border-maroon pb-1.5 text-2xl">Specifications</h4>
            <dl className="mt-1 text-[0.9375rem]">
              {specs
                .filter((row): row is [string, string] => !!row[1])
                .map(([label, value]) => (
                  <RateLine key={label} label={label}>{value}</RateLine>
                ))}
            </dl>
          </div>

          {trailer.features.length > 0 && (
            <div>
              <h4 className="lettering border-b-[3px] border-maroon pb-1.5 text-2xl">Features</h4>
              <ul className="mt-2 space-y-1.5">
                {trailer.features.map((f) => (
                  <li key={f} className="flex gap-2 text-[0.9375rem]">
                    <span aria-hidden="true" className="mt-2.5 h-[3px] w-4 shrink-0 bg-rule" />
                    {f}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <Button asChild variant="outline" className="w-full">
            <Link href={`/trailers/${trailer.id}`}>Full listing</Link>
          </Button>
        </div>
      </div>
    </DialogContent>
  );
}
