import { cn } from "@/lib/utils";

/** Stencilled unit number on a maroon tag. Renders nothing when the unit has no number on file. */
export function UnitTag({ unit, className }: { unit: string | null | undefined; className?: string }) {
  if (!unit) return null;
  return (
    <p className={cn("min-w-[88px] shrink-0 self-start bg-maroon px-2 pb-2 pt-1.5 text-center font-stencil text-[1.6875rem] font-normal leading-none text-cream", className)}>
      <span className="lettering mb-0.5 block text-[1.0625rem] tracking-[0.14em] text-gilt">Unit </span>
      {unit}
    </p>
  );
}
