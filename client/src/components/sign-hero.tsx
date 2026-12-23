import type { ReactNode } from "react";
import { Link } from "wouter";
import FleetPhoto from "@/components/fleet-photo";
import { PinstripeRule, PricePlate, RentButton } from "@/components/brand";
import type { PublicTrailer } from "@shared/schema";
import { formatTrailerAlt, formatUnitLabel, isRepresentativePhoto } from "@shared/trailer-format";
import { cn } from "@/lib/utils";

const leadPhoto = (t: PublicTrailer) => t.photos.find((p) => p.isPrimary) ?? t.photos[0];

/** The listed unit to show at the head of a page, by preference one photographed itself. */
export function heroUnitOf(units: PublicTrailer[]): PublicTrailer | undefined {
  const pictured = units.filter((u) => u.photos.length > 0);
  // Not the first one when there is a choice: that is the first card right below.
  const own = pictured.filter((u) => !isRepresentativePhoto(leadPhoto(u)?.url));
  return own[1] ?? own[0] ?? pictured[0];
}

interface SignHeroProps {
  title: string;
  /** Lettered line under the title. */
  line: ReactNode;
  lead?: ReactNode;
  /** The lead comes later on a phone, printed by the page itself. */
  leadLaterOnPhone?: boolean;
  plate: { label: string; price: string; note: string; cta: string; href: string };
  other: { href: string; text: string };
  /** Undefined while the list loads. */
  unit?: PublicTrailer;
  loading?: boolean;
}

const TITLE_ONE_LINE = 42;

/** Head of the rental pages: the painted title across the page, the price board with its rent button, a trailer from the lot. */
export default function SignHero({ title, line, lead, leadLaterOnPhone, plate, other, unit, loading }: SignHeroProps) {
  const photo = unit && leadPhoto(unit);
  return (
    <section className="mx-auto max-w-[1200px] px-5 pb-6 pt-4">
      <PinstripeRule />
      <h1
        className={cn(
          "mt-3 text-[clamp(1.75rem,4.6vw,2.75rem)] uppercase leading-[1.08] [text-shadow:2px_2px_0_hsl(var(--background)),3px_3px_0_hsl(var(--brass))]",
          title.length <= TITLE_ONE_LINE && "lg:text-[min(3.1vw,2.25rem)]",
        )}
      >
        {title}
      </h1>
      <p className="lettering mt-2.5 text-[clamp(1.25rem,2.3vw,1.625rem)] !leading-[1.1]">{line}</p>
      <PinstripeRule className="mt-3" />

      <div className={cn("mt-4 grid gap-x-8 gap-y-3", (photo || loading) && "sm:grid-cols-2")}>
        <PricePlate
          as="p"
          label={plate.label}
          price={plate.price}
          per="a month, flat"
          note={plate.note}
          action={<RentButton href={plate.href} size="xl" className="w-full">{plate.cta}</RentButton>}
        />
        {(photo || loading) && (
          // On a phone the trailers themselves come next, so this picture stays off it.
          <figure className="hidden bg-maroon p-2 sm:flex sm:flex-col">
            <div className="relative min-h-0 flex-1 overflow-hidden border-[7px] border-cream">
              {unit && photo ? (
                <FleetPhoto
                  src={photo.url}
                  alt={formatTrailerAlt(unit, isRepresentativePhoto(photo.url) ? "representative fleet photo" : undefined)}
                  className="absolute inset-0 h-full w-full object-[50%_40%]"
                />
              ) : (
                <div aria-hidden="true" className="h-full w-full bg-secondary" />
              )}
            </div>
            <figcaption className="lettering min-h-8 px-1 pb-0.5 pt-2 text-center text-[1.375rem] text-cream">
              {unit && photo && (isRepresentativePhoto(photo.url) ? "Representative fleet photo" : formatUnitLabel(unit))}
            </figcaption>
          </figure>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-10 gap-y-1 max-lg:justify-center">
        {lead && <p className={cn("max-w-[900px] text-[1.0625rem] leading-relaxed lg:flex-1", leadLaterOnPhone && "max-sm:hidden")}>{lead}</p>}
        <Link href={other.href} className="inline-flex min-h-11 items-center font-bold text-primary underline underline-offset-4 hover:decoration-2">
          {other.text}
        </Link>
      </div>
    </section>
  );
}
