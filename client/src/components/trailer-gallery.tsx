import { useState } from "react";
import { Thermometer, Package, ChevronLeft, ChevronRight } from "lucide-react";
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
          <img src={active.url} alt={name} className="w-full h-full object-cover" />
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
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {sorted.map((photo, i) => (
            <button
              key={photo.id}
              type="button"
              onClick={() => setActiveIdx(i)}
              aria-current={i === activeIdx}
              className={`aspect-square overflow-hidden border-[3px] ${
                i === activeIdx ? "border-primary" : "border-border hover:border-brass"
              }`}
            >
              <img src={photo.url} alt={`${name}, view ${i + 1}`} className="w-full h-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
