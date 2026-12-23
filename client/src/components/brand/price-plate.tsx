import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface PricePlateProps {
  /** What is priced: "Reefers". */
  label: ReactNode;
  /** The price as printed: "$1,790". Leave out for a plate with no number on it. */
  price?: ReactNode;
  /** Under the price: "a month, flat". */
  per?: ReactNode;
  /** One or two lines under the brass rule. Left off a phone when there is a price, where plates sit side by side. */
  note?: ReactNode;
  /** The rent button. */
  action?: ReactNode;
  /** Heading level of the label. */
  as?: "h2" | "h3" | "p";
  className?: string;
}

/** Double-bordered price plate, as on a printed rate card. */
export function PricePlate({ label, price, per, note, action, as: Tag = "h2", className }: PricePlateProps) {
  return (
    <div className={cn("paper flex min-w-0 border-4 border-maroon bg-card p-1", className)}>
      <div className="flex min-w-0 flex-1 flex-col border border-maroon px-1.5 py-2.5 text-center sm:p-3.5">
        <Tag className="lettering text-[1.625rem] tracking-[0.09em] text-heading sm:text-[1.9375rem]">{label}</Tag>
        {price && <p className="mt-0.5 font-display text-[clamp(2.125rem,5vw,3.75rem)] leading-[1.08]">{price}</p>}
        {per && <p className="lettering mb-2.5 mt-1 text-xl text-heading sm:text-2xl">{per}</p>}
        {note && <div className={cn("mb-3 border-t border-brass pt-2.5 text-[0.9375rem] font-semibold leading-snug", price ? "max-sm:hidden" : "mt-2.5")}>{note}</div>}
        {action && <div className="mt-auto">{action}</div>}
      </div>
    </div>
  );
}
