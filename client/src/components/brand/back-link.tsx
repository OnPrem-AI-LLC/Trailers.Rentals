import { ArrowLeft } from "lucide-react";
import { SectionLink } from "./section-link";

/** The way back, lettered over the page title. Goes in PageTitle's kicker, or alone at the top of a page. */
export function BackLink({ href, children }: { href: string; children: string }) {
  return (
    <SectionLink href={href} className="lettering inline-flex min-h-11 items-center gap-2 text-xl text-heading underline-offset-4 hover:underline">
      <ArrowLeft aria-hidden="true" className="h-5 w-5" />
      {children}
    </SectionLink>
  );
}
