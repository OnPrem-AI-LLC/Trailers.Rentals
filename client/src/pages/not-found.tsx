import { Button } from "@/components/ui/button";
import { CallTheYard, Panel, RentButton } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { COMPANY } from "@shared/constants";

export default function NotFound() {
  return (
    <PageShell width="medium" className="py-12 sm:py-16">
      <Panel className="mx-auto max-w-2xl text-center">
        <p className="font-stencil text-[4rem] leading-none text-heading">404</p>
        <h1 className="mt-2 text-[clamp(1.625rem,4vw,2.25rem)] uppercase leading-tight">That page isn't here</h1>
        <p className="mt-3 text-[1.0625rem] leading-relaxed">
          The link may be old, or the unit it pointed to is no longer listed.
          Every trailer available to rent right now is on the home page.
        </p>
        <RentButton href="/#trailers" className="mt-6 w-full sm:w-auto">Rent a trailer</RentButton>
        <CallTheYard className="mt-5" />
        <div className="mt-3">
          <Button asChild variant="link" className="font-sans text-base font-bold normal-case tracking-normal">
            <a href={`mailto:${COMPANY.email}`}>Email {COMPANY.email}</a>
          </Button>
        </div>
      </Panel>
    </PageShell>
  );
}
