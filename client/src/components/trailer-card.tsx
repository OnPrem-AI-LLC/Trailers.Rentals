import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { RentButton, UnitTag } from "@/components/brand";
import type { PublicTrailer } from "@shared/schema";
import { formatTrailerName, formatPrice } from "@/lib/trailer-utils";
import { formatTrailerAlt, isRepresentativePhoto } from "@shared/trailer-format";

// A listed unit is for rent, so only the other states get a tag.
const STATUS_TAGS: Record<string, { label: string; className: string }> = {
  rented: { label: "Rented", className: "badge-rented" },
  maintenance: { label: "In Service", className: "badge-maintenance" },
  inactive: { label: "Retired", className: "badge-maintenance" },
};

interface TrailerCardProps {
  trailer: PublicTrailer;
  // Opens the expanded details dialog. Without it, the card opens the unit page.
  onQuickView?: (trailer: PublicTrailer) => void;
}

export default function TrailerCard({ trailer, onQuickView }: TrailerCardProps) {
  const [, navigate] = useLocation();
  const primaryPhoto = trailer.photos.find((p) => p.isPrimary) || trailer.photos[0];
  const isAvailable = trailer.status === "available";
  const name = formatTrailerName(trailer);
  const representative = isRepresentativePhoto(primaryPhoto?.url);
  const openDetails = () => (onQuickView ? onQuickView(trailer) : navigate(`/trailers/${trailer.id}`));

  const statusTag = isAvailable ? null : (STATUS_TAGS[trailer.status] ?? { label: trailer.status, className: "badge-maintenance" });
  const facts = [trailer.location, trailer.vinLast6 ? `VIN ending ${trailer.vinLast6}` : null].filter(Boolean).join(" · ");

  return (
    <article className="flex min-w-0 flex-col">
      {/* Photo + headline open the expanded details */}
      <button type="button" onClick={openDetails} aria-label={`View details for ${name}`} className="group flex w-full flex-1 flex-col text-left">
        <div className="relative w-full border-4 border-maroon bg-secondary">
          {primaryPhoto ? (
            <img
              src={primaryPhoto.url}
              alt={formatTrailerAlt(trailer, representative ? "representative fleet photo" : undefined)}
              loading="lazy"
              className="block aspect-[3/2] w-full object-cover object-[50%_35%] sm:aspect-[6/5]"
            />
          ) : (
            <div className="grid aspect-[3/2] w-full place-items-center sm:aspect-[6/5]">
              <span className="lettering text-2xl text-muted-foreground">Photos coming soon</span>
            </div>
          )}
          {statusTag && <span className={`absolute left-2 top-2 ${statusTag.className}`}>{statusTag.label}</span>}
          {representative && (
            <span className="absolute bottom-0 right-0 bg-maroon px-2 py-1 text-xs font-semibold text-cream">
              Representative fleet photo
            </span>
          )}
        </div>

        <div className="flex w-full gap-3 pb-2.5">
          <UnitTag unit={trailer.unitNumber} />
          <div className="min-w-0 pt-2">
            <h3 className="font-label text-[1.8125rem] font-normal leading-[1.05] tracking-[0.02em] underline-offset-4 group-hover:underline">{name}</h3>
            {trailer.description && <p className="mt-1 line-clamp-2 text-[0.9375rem] leading-snug">{trailer.description}</p>}
            <p className="mt-1 text-[0.9375rem] leading-snug">
              {trailer.type === "reefer"
                ? trailer.engineHourRate
                  ? `No mileage fees. Reefer engine hours billed at ${formatPrice(trailer.engineHourRate)}/engine hour.`
                  : "Reefer engine hours included. No mileage fees."
                : "No mileage fees. No hidden fees."}
            </p>
            {facts && <p className="mt-1 text-sm text-muted-foreground">{facts}</p>}
          </div>
        </div>
      </button>

      <div className="flex items-center justify-between gap-3 border-t border-maroon">
        <p className="whitespace-nowrap font-display text-4xl leading-[1.35]">
          {formatPrice(trailer.priceMonthly)}{" "}
          <span className="font-label text-[1.6875rem] leading-none tracking-[0.03em] text-heading">a month</span>
        </p>
        <button
          type="button"
          onClick={openDetails}
          aria-label={`Details for ${name}`}
          className="min-h-11 px-1 font-bold text-primary underline underline-offset-[3px] hover:decoration-2"
        >
          Details
        </button>
      </div>
      {isAvailable ? (
        <RentButton href={`/apply/${trailer.id}`} size="xl" className="w-full">Rent this trailer</RentButton>
      ) : (
        <Button variant="outline" size="xl" className="w-full" disabled>Currently Unavailable</Button>
      )}
    </article>
  );
}
