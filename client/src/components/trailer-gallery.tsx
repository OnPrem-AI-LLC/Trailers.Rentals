import { useState } from "react";
import { Thermometer, Package, ChevronLeft, ChevronRight } from "lucide-react";
import FleetPhoto from "@/components/fleet-photo";
import type { TrailerPhoto } from "@shared/schema";
import { isRepresentativePhoto, REPRESENTATIVE_PHOTO_NOTE } from "@shared/trailer-format";

interface TrailerGalleryProps {
  photos: TrailerPhoto[];
  name: string;
  type: string;
}

// Main image with arrows, a count and thumbnails. Shared by the unit page and
// the quick-view dialog on the home page.
export default function TrailerGallery({ photos, name, type }: TrailerGalleryProps) {
  const [activeIdx, setActiveIdx] = useState(0);

  const sorted = [...photos].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.displayOrder - b.displayOrder;
  });
  const active = sorted[activeIdx] ?? sorted[0] ?? null;
  const prev = () => setActiveIdx((i) => (i - 1 + sorted.length) % sorted.length);
  const next = () => setActiveIdx((i) => (i + 1) % sorted.length);

  return (
    <div className="space-y-3">
      <div className="relative aspect-[4/3] border-4 border-maroon bg-secondary overflow-hidden group">
        {active ? (
          <FleetPhoto src={active.url} alt={name} className="h-full w-full" />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-muted-foreground">
            {type === "reefer" ? <Thermometer className="w-12 h-12" /> : <Package className="w-12 h-12" />}
            <span className="lettering text-2xl">Photos coming soon</span>
          </div>
        )}
        {sorted.length > 1 && (
          <>
            <button
              type="button"
              onClick={prev}
              className="absolute left-0 top-1/2 grid h-12 w-11 -translate-y-1/2 place-items-center bg-maroon text-cream hover:text-gilt"
              aria-label="Previous photo"
            >
              <ChevronLeft className="w-6 h-6" />
            </button>
            <button
              type="button"
              onClick={next}
              className="absolute right-0 top-1/2 grid h-12 w-11 -translate-y-1/2 place-items-center bg-maroon text-cream hover:text-gilt"
              aria-label="Next photo"
            >
              <ChevronRight className="w-6 h-6" />
            </button>
            <span className="absolute bottom-0 right-0 bg-maroon px-2.5 py-1.5 font-label text-lg leading-none tracking-wider text-cream" aria-live="polite">
              {activeIdx + 1} of {sorted.length}
            </span>
          </>
        )}
      </div>

      {active && isRepresentativePhoto(active.url) && (
        <p className="text-sm text-muted-foreground leading-snug">{REPRESENTATIVE_PHOTO_NOTE}</p>
      )}

      {sorted.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-1 sm:grid sm:grid-cols-6 sm:overflow-visible sm:pb-0">
          {sorted.map((photo, i) => (
            <button
              key={photo.id}
              type="button"
              onClick={() => setActiveIdx(i)}
              aria-current={i === activeIdx}
              className={`aspect-square w-[4.5rem] shrink-0 overflow-hidden border-[3px] sm:w-auto ${
                i === activeIdx ? "border-primary" : "border-border hover:border-brass"
              }`}
            >
              <FleetPhoto src={photo.url} alt={`${name}, view ${i + 1}`} className="h-full w-full" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
