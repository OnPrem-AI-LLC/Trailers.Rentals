import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { PinstripeRule } from "./pinstripe-rule";

interface BandProps {
  children: ReactNode;
  id?: string;
  /** Classes for the inner column. */
  className?: string;
}

/** Full-width maroon band edged with a brass pinstripe. Tokens turn over inside it (see README). */
export function Band({ children, id, className }: BandProps) {
  return (
    <section id={id} className="band">
      <PinstripeRule />
      <div className={cn("mx-auto max-w-[1200px] px-5 py-7", className)}>{children}</div>
      <PinstripeRule />
    </section>
  );
}
