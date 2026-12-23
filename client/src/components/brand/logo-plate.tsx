import logoPath from "@assets/Deluxe Logo_1758417985453.jpg";
import { cn } from "@/lib/utils";

/** The company logo printed on a cream plate. Set its width with className. */
export function LogoPlate({ className }: { className?: string }) {
  return (
    <span className={cn("block shrink-0 overflow-hidden bg-cream", className)}>
      {/* The multiply blend lets the cream through the logo's white ground. */}
      <img src={logoPath} alt="Deluxe Logistics" width={575} height={402} className="block aspect-[575/390] w-full object-cover mix-blend-multiply" />
    </span>
  );
}
