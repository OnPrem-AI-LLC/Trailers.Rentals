import type { ReactNode } from "react";
import { COMPANY, YARD } from "@shared/constants";
import { LANDING_LIST, MARKET } from "@shared/seo";
import { GUIDE_LIST } from "@shared/guides";
import { LogoPlate, PinstripeRule, SectionLink } from "@/components/brand";

function FooterColumn({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <p className="lettering border-b-[3px] border-maroon pb-1.5 text-2xl text-heading">{title}</p>
      <div className="mt-1 text-[0.9375rem]">{children}</div>
    </div>
  );
}

function FooterLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <SectionLink href={href} className="flex min-h-11 items-center underline-offset-4 hover:text-primary hover:underline lg:min-h-8">
      {children}
    </SectionLink>
  );
}

/** `rule={false}` when a Band sits right above, whose own pinstripe already closes the page. */
export default function Footer({ rule = true }: { rule?: boolean }) {
  return (
    <footer className="mt-auto bg-background">
      {rule && <PinstripeRule />}
      <div className="mx-auto max-w-[1200px] px-5 pb-8 pt-7">
        <div className="grid gap-x-12 gap-y-8 sm:grid-cols-2 lg:grid-cols-[1.1fr_1fr_0.8fr_1.3fr]">
          <div>
            <SectionLink href="/" className="inline-block">
              <LogoPlate className="w-[150px]" />
            </SectionLink>
            <p className="mt-2 max-w-xs text-[0.9375rem] font-semibold">
              Flat rates. Reefer hours included. No mileage fees. No BS.
            </p>
          </div>

          <FooterColumn title="Rentals">
            <FooterLink href="/#trailers">Available Trailers</FooterLink>
            {LANDING_LIST.map((l) => (
              <FooterLink key={l.path} href={l.path}>{l.cta}</FooterLink>
            ))}
            {GUIDE_LIST.map((g) => (
              <FooterLink key={g.path} href={g.path}>{g.nav}</FooterLink>
            ))}
            <FooterLink href="/services">Equipment & Services</FooterLink>
            <FooterLink href="/login">Renter Login</FooterLink>
          </FooterColumn>

          <FooterColumn title="Company">
            <FooterLink href="/jobs">Driver Hiring</FooterLink>
            {/* Privacy policy and terms pages don't exist yet; link them here once they do. */}
            <FooterLink href="/legal">Legal</FooterLink>
          </FooterColumn>

          <FooterColumn title="Contact">
            <p className="mt-2">Yard: {YARD.fullAddress}</p>
            <p>{YARD.landmark.charAt(0).toUpperCase() + YARD.landmark.slice(1)}</p>
            <a href={`mailto:${COMPANY.email}`} className="flex min-h-11 items-center font-bold text-primary underline underline-offset-4 hover:decoration-2">
              {COMPANY.email}
            </a>
            <p className="max-w-sm">
              Reefer and dry van rentals for {MARKET.cityState}, Winchester, VA, Hagerstown, MD, Chambersburg, PA and the I-81 corridor.
            </p>
          </FooterColumn>
        </div>

        <p className="mt-8 border-t border-maroon pt-4 text-[0.9375rem] font-semibold">
          © {new Date().getFullYear()} Deluxe Logistics Inc. All rights reserved.
        </p>
      </div>
    </footer>
  );
}
