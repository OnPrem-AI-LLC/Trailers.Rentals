import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PinstripeRule } from "./pinstripe-rule";

interface PageTitleProps {
  title: ReactNode;
  /** Small lettered line above the title: a back link, a section name. */
  kicker?: ReactNode;
  lead?: ReactNode;
  /** Buttons on the right (below the title on a phone). */
  actions?: ReactNode;
  className?: string;
}

/** The page's h1, lettered over a pinstripe. Every inner page opens with it. */
export function PageTitle({ title, kicker, lead, actions, className }: PageTitleProps) {
  return (
    <div className={cn("mb-6", className)}>
      {kicker && <div className="lettering mb-2 text-xl text-muted-foreground">{kicker}</div>}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <h1 className="min-w-0 break-words text-[clamp(1.625rem,4vw,2.5rem)] leading-[1.1]">{title}</h1>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      <PinstripeRule className="mt-3" />
      {lead && <p className="mt-3 max-w-3xl text-[1.0625rem]">{lead}</p>}
    </div>
  );
}
