import { Link } from "wouter";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import TrailerGallery from "@/components/trailer-gallery";
import TrailerSpecs from "@/components/trailer-specs";
import { RentButton, UnitTag } from "@/components/brand";
import type { PublicTrailer } from "@shared/schema";
import { formatTrailerName, formatPrice } from "@/lib/trailer-utils";
import { formatTrailerAlt } from "@shared/trailer-format";
import { SERVICE_PLAN, formatCents } from "@shared/pricing";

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
    trailer.vinLast6 ? `VIN ending ${trailer.vinLast6}` : null,
    trailer.location,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <DialogContent className="max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-4xl gap-0 overflow-y-auto p-0">
      {/* Price and rent button first; on a wide screen the photos stand beside them. */}
      <div className="grid min-w-0 md:grid-cols-[1.1fr_1fr] md:grid-rows-[auto_1fr]">
        <div className="min-w-0 p-4 md:col-start-2 md:px-6 md:pb-0 md:pt-6">
          <DialogHeader className="min-h-14 flex-row items-start gap-3 space-y-0 pr-9 text-left">
            <UnitTag unit={trailer.unitNumber} />
            <div className="min-w-0">
              <DialogTitle className="font-label text-[1.75rem] font-normal leading-[1.05] tracking-[0.02em] sm:text-[2rem]">{name}</DialogTitle>
              {specLine ? (
                <DialogDescription className="mt-1 text-sm">{specLine}</DialogDescription>
              ) : (
                <DialogDescription className="sr-only">Unit details</DialogDescription>
              )}
            </div>
          </DialogHeader>

          <div className="mt-3 border-y border-maroon py-3">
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
            <RentButton href={`/apply/${trailer.id}`} size="xl" className="mt-3 w-full">Rent this trailer</RentButton>
            <p className="mt-2 text-center text-sm text-muted-foreground">Application typically reviewed within 24 hours</p>
          </div>
        </div>

        <div className="min-w-0 border-y border-maroon bg-secondary p-4 md:col-start-1 md:row-span-2 md:row-start-1 md:border-y-0 md:border-r md:p-5">
          <TrailerGallery key={trailer.id} photos={trailer.photos} name={formatTrailerAlt(trailer)} type={trailer.type} />
        </div>

        <div className="min-w-0 space-y-5 p-4 md:col-start-2 md:p-6 md:pt-4">
          <p className="text-sm text-muted-foreground">
            No mileage fees · {isReefer ? "Engine hours included" : "No hidden fees"} · Optional {formatCents(SERVICE_PLAN.monthlyCents)}/mo {SERVICE_PLAN.name.toLowerCase()} · Refundable deposit: one month's rent
          </p>
          {trailer.description && <p className="leading-relaxed">{trailer.description}</p>}

          <TrailerSpecs trailer={trailer} as="h4" />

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
