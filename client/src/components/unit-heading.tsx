import type { ReactNode } from "react";
import { UnitTag } from "@/components/brand";

interface UnitHeadingProps {
  /** The unit as the server names it: "2014 Wabash Dry Van, unit 5821". */
  label: string;
  as?: "h2" | "h3" | "p";
  /** Lines under the name: the rate, the VIN. */
  children?: ReactNode;
}

/** A trailer's name with its number on a stencilled tag, for the signed-in pages. */
export default function UnitHeading({ label, as: Tag = "h3", children }: UnitHeadingProps) {
  // formatUnitLabel in shared/trailer-format.ts writes the ", unit" part.
  const [name, unit] = label.split(", unit ");
  return (
    <div className="flex min-w-0 gap-3">
      <UnitTag unit={unit} />
      <div className="min-w-0 text-[0.9375rem]">
        <Tag className="font-label text-[1.6875rem] font-normal leading-[1.05] tracking-[0.02em] text-heading">{name}</Tag>
        {children}
      </div>
    </div>
  );
}
