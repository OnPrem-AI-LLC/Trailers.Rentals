import { useId } from "react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface PanelProps {
  children: ReactNode;
  /** Lettered heading over a rule at the top of the panel. */
  title?: ReactNode;
  /** Right side of the title row: a button, a count, a status tag. */
  action?: ReactNode;
  as?: "h2" | "h3";
  id?: string;
  className?: string;
}

/** Plain bordered paper panel for forms, summaries and admin blocks. */
export function Panel({ children, title, action, as: Tag = "h2", id, className }: PanelProps) {
  const titleId = useId();
  return (
    <section id={id} aria-labelledby={title ? titleId : undefined} className={cn("paper min-w-0 border-2 border-maroon bg-card p-4 sm:p-6", className)}>
      {(title || action) && (
        <div className="mb-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b-[3px] border-maroon pb-2">
          {title && <Tag id={titleId} className="lettering text-[1.625rem] text-heading">{title}</Tag>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
