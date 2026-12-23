import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PinstripeRule } from "./pinstripe-rule";

interface SectionHeadingProps {
  title: string;
  /** One line under the heading. */
  lead?: ReactNode;
  as?: "h1" | "h2" | "h3";
  className?: string;
  titleClassName?: string;
}

// How many slab capitals fit on one line with a proper length of rule on both
// sides: on a phone, and on anything wider (the type grows with the page).
const PHONE_FITS = 17;
const WIDE_FITS = 33;

/**
 * A section title in slab capitals, centred between two pinstripe rules. A
 * title too long for that is ruled above and below instead, as on the hero.
 */
export function SectionHeading({ title, lead, as: Tag = "h2", className, titleClassName }: SectionHeadingProps) {
  const stackedOnPhone = title.length > PHONE_FITS;
  const stacked = title.length > WIDE_FITS;
  const side = cn("min-w-3 flex-1", stacked ? "hidden" : stackedOnPhone && "max-sm:hidden");
  const over = stacked ? "" : "sm:hidden";
  return (
    <div className={cn("mb-6", className)}>
      {stackedOnPhone && <PinstripeRule className={cn("mb-2.5", over)} />}
      <div className="flex items-center justify-center gap-2.5">
        <PinstripeRule className={side} />
        <Tag className={cn("text-center text-[clamp(1.375rem,4vw,2.625rem)] uppercase leading-[1.1]", titleClassName)}>{title}</Tag>
        <PinstripeRule className={side} />
      </div>
      {stackedOnPhone && <PinstripeRule className={cn("mt-2.5 rotate-180", over)} />}
      {lead && <p className="mx-auto mt-2.5 max-w-3xl text-balance text-center text-[1.0625rem] font-semibold">{lead}</p>}
    </div>
  );
}
