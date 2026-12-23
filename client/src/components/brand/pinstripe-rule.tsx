import { cn } from "@/lib/utils";

/** The thick-and-thin double rule. Maroon on paper, brass inside a Band. */
export function PinstripeRule({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("pinstripe", className)} />;
}
