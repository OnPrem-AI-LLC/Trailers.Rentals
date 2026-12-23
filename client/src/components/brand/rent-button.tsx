import type { AnchorHTMLAttributes, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { ButtonProps } from "@/components/ui/button";
import { SectionLink } from "./section-link";

interface RentButtonProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
  /** "maroon" follows the surface (gold inside a Band); "gold" is always gold. */
  tone?: "maroon" | "gold";
  size?: ButtonProps["size"];
  children: ReactNode;
}

/** The rent link, drawn as the strongest button on the page. For a submit button use <Button variant="rent">. */
export function RentButton({ tone = "maroon", size = "lg", className, children, ...props }: RentButtonProps) {
  return (
    <Button asChild variant={tone === "gold" ? "rent-gold" : "rent"} size={size} className={className}>
      <SectionLink {...props}>{children}</SectionLink>
    </Button>
  );
}
