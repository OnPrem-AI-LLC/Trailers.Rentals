import type { ReactNode } from "react";

/** One line of a printed rate sheet: label, dotted leader, value. Put inside a <dl>. */
export function RateLine({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2 py-1.5">
      <dt className="max-w-[62%] shrink-0">{label}</dt>
      <span aria-hidden="true" className="min-w-4 flex-1 border-b-2 border-dotted border-brass" />
      <dd className="text-right font-bold text-heading">{children}</dd>
    </div>
  );
}
