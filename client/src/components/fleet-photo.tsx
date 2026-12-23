import type { ImgHTMLAttributes } from "react";
import { isRepresentativePhoto } from "@shared/trailer-format";
import { cn } from "@/lib/utils";

/**
 * A trailer photo that fills its frame. The fleet collages have a caption
 * printed along their bottom edge that a crop cuts into; it is pushed out of
 * the frame, and the page prints the label itself. The frame must clip.
 */
export default function FleetPhoto({ src, className, ...props }: ImgHTMLAttributes<HTMLImageElement> & { src: string }) {
  return <img src={src} className={cn("block object-cover", isRepresentativePhoto(src) && "origin-top scale-[1.09]", className)} {...props} />;
}

export function RepresentativeTag() {
  return (
    <span className="absolute bottom-0 right-0 bg-maroon px-2 py-1 text-xs font-semibold text-cream">Representative fleet photo</span>
  );
}
