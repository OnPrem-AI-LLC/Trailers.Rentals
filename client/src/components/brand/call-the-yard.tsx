import { COMPANY, PHONE_HREF } from "@shared/constants";
import { cn } from "@/lib/utils";

/** "Call the yard" over the number, as on the cab door. Renders nothing while COMPANY.phone is empty. */
export function CallTheYard({ label = "Call the yard", large, className }: { label?: string; large?: boolean; className?: string }) {
  if (!PHONE_HREF) return null;
  return (
    <a href={PHONE_HREF} className={cn("group block min-h-11 whitespace-nowrap", className)}>
      <span className={cn("lettering block text-foreground", large ? "text-[1.6875rem]" : "text-xl")}>{label}</span>
      <span
        className={cn(
          "block font-black leading-[1.1] text-heading underline-offset-4 group-hover:underline",
          large ? "mt-1 text-[clamp(2.25rem,6.4vw,4.5rem)] tracking-tight" : "text-[1.4375rem]",
        )}
      >
        {COMPANY.phone}
      </span>
    </a>
  );
}
