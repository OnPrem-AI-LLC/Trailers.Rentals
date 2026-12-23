import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PinstripeRule } from "./pinstripe-rule";

interface SectionHeadingProps {
  title: ReactNode;
  /** One line under the heading. */
  lead?: ReactNode;
  as?: "h1" | "h2" | "h3";
  className?: string;
}

/** A section title in slab capitals, centred between two pinstripe rules. */
export function SectionHeading({ title, lead, as: Tag = "h2", className }: SectionHeadingProps) {
  return (
    <div className={cn("mb-6", className)}>
      <div className="flex items-center gap-2.5">
        <PinstripeRule className="min-w-3 flex-1" />
        <Tag className="max-w-[calc(100%-3rem)] text-center text-[clamp(1.375rem,4vw,2.625rem)] uppercase leading-[1.1]">{title}</Tag>
        <PinstripeRule className="min-w-3 flex-1" />
      </div>
      {lead && <p className="mx-auto mt-2 max-w-3xl text-balance text-center text-[1.0625rem] font-semibold">{lead}</p>}
    </div>
  );
}
