import { forwardRef } from "react";
import type { AnchorHTMLAttributes } from "react";
import { Link } from "wouter";
import { scrollToHash } from "@/lib/scroll-to-hash";

type SectionLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

/** A wouter Link that also works for sections: "/#trailers" scrolls there from any page. */
export const SectionLink = forwardRef<HTMLAnchorElement, SectionLinkProps>(({ onClick, href, ...props }, ref) => (
  <Link
    ref={ref}
    href={href}
    onClick={(e: React.MouseEvent<HTMLAnchorElement>) => {
      onClick?.(e);
      // After the address changes. From another page, Home does this when it mounts.
      if (href.includes("#")) setTimeout(() => scrollToHash(), 0);
    }}
    {...props}
  />
));
SectionLink.displayName = "SectionLink";
