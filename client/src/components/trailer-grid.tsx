import { Skeleton } from "@/components/ui/skeleton";
import TrailerCard from "@/components/trailer-card";
import type { PublicTrailer } from "@shared/schema";
import { cn } from "@/lib/utils";

const GRID = "flex flex-wrap justify-center gap-x-6 gap-y-9";
const THIRD = "w-full sm:w-[calc(50%-0.75rem)] lg:w-[calc((100%-3rem)/3)]";
const HALF = "w-full sm:w-[calc(50%-0.75rem)] lg:max-w-[480px]";

/** Trailer cards three abreast. A short last row stands in the middle, and two trailers alone get bigger cards. */
export default function TrailerGrid({ trailers, onQuickView }: { trailers: PublicTrailer[]; onQuickView?: (t: PublicTrailer) => void }) {
  return (
    <div className={GRID}>
      {trailers.map((t) => (
        <div key={t.id} className={cn("flex", trailers.length === 2 ? HALF : THIRD)}>
          <TrailerCard trailer={t} onQuickView={onQuickView} />
        </div>
      ))}
    </div>
  );
}

export function TrailerGridSkeleton() {
  return (
    <div className={GRID} aria-busy="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className={cn("space-y-3", THIRD)}>
          <Skeleton className="aspect-[3/2] w-full border-4 border-maroon sm:aspect-[6/5]" />
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-[58px] w-full" />
        </div>
      ))}
    </div>
  );
}
