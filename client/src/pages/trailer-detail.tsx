import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import Header from "@/components/header";
import Footer from "@/components/footer";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Band, Panel, PinstripeRule, PricePlate, RentButton, SectionHeading, UnitTag, BackLink } from "@/components/brand";
import TrailerSpecs from "@/components/trailer-specs";
import TrailerGallery from "@/components/trailer-gallery";
import type { PublicTrailer } from "@shared/schema";
import { formatTypeLabel, formatTrailerName, formatPrice } from "@/lib/trailer-utils";
import { formatTrailerAlt } from "@shared/trailer-format";
import { trailerTitle } from "@shared/seo";
import { usePageTitle } from "@/hooks/use-page-title";
import { SERVICE_PLAN, formatCents } from "@shared/pricing";

const column = "mx-auto max-w-[1200px] px-5";

export default function TrailerDetail() {
  const { id } = useParams();
  const [, navigate] = useLocation();
  const { user, isLoading: authLoading } = useAuth();

  const { data: trailer, isLoading, isError } = useQuery<PublicTrailer>({
    queryKey: ["/api/trailers", id],
    queryFn: async () => {
      const res = await fetch(`/api/trailers/${id}`);
      if (!res.ok) throw new Error("Not found");
      return res.json();
    },
    enabled: !!id,
  });
  usePageTitle(trailer ? trailerTitle(formatTrailerName(trailer), trailer.priceMonthly) : null);

  if (isLoading) {
    return (
      <div className="flex min-h-screen flex-col">
        <Header />
        <main className={`${column} grid w-full flex-1 gap-x-10 gap-y-5 py-7 lg:grid-cols-2`} aria-busy="true">
          <Skeleton className="aspect-[4/3] w-full border-4 border-maroon max-lg:order-last" />
          <div className="space-y-4">
            <Skeleton className="h-12 w-3/4" />
            <Skeleton className="h-52 w-full" />
          </div>
        </main>
        <Footer />
      </div>
    );
  }

  if (isError || !trailer) {
    return (
      <div className="flex min-h-screen flex-col">
        <Header />
        <main className="mx-auto w-full max-w-2xl flex-1 px-5 py-12">
          <Panel className="text-center">
            <h2 className="text-[1.75rem] leading-tight">This unit isn't listed right now</h2>
            <p className="mb-5 mt-2 text-[1.0625rem]">It may have been rented or taken in for service.</p>
            <RentButton href="/#trailers">See available trailers</RentButton>
          </Panel>
        </main>
        <Footer />
      </div>
    );
  }

  const isAvailable = trailer.status === "available";
  const isReefer = trailer.type === "reefer";
  const features = trailer.features;
  const name = formatTrailerName(trailer);
  const facts = [
    trailer.vinLast6 ? `VIN ending ${trailer.vinLast6}` : null,
    trailer.location,
  ]
    .filter(Boolean)
    .join(" · ");
  const rent = () => navigate(`/apply/${trailer.id}`);

  return (
    <div className="flex min-h-screen flex-col">
      <Header />

      <main className="flex-1">
      <div className={`${column} pb-10 pt-2`}>
        <BackLink href="/">All trailers</BackLink>

        {/* Phone: name, price and rent button, then the photos. Desktop: photos on the left. */}
        <div className="grid gap-x-10 gap-y-4 lg:grid-cols-2 lg:grid-rows-[auto_auto_1fr]">
          <div className="min-w-0">
            <div className="flex items-start gap-3.5">
              <UnitTag unit={trailer.unitNumber} />
              <div className="min-w-0">
                <h1 className="break-words text-[clamp(1.5rem,3.2vw,2.25rem)] uppercase leading-[1.1]">{name}</h1>
                {facts && <p className="mt-1 text-[0.9375rem] text-muted-foreground">{facts}</p>}
              </div>
            </div>
            <PinstripeRule className="mt-3" />
          </div>

          <PricePlate
            as="p"
            label={formatTypeLabel(trailer.type)}
            price={formatPrice(trailer.priceMonthly)}
            per="a month"
            action={
              isAvailable ? (
                <>
                  <Button variant="rent" size="xl" className="w-full" onClick={rent} disabled={authLoading}>
                    Rent this trailer
                  </Button>
                  <p className="mt-2 text-[0.9375rem] font-semibold">Application typically reviewed within 24 hours</p>
                  {!authLoading && !user && (
                    <p className="text-[0.9375rem]">
                      Already have an account?{" "}
                      <Link href={`/login?redirect=/trailers/${trailer.id}`} className="inline-flex min-h-11 items-center font-bold text-primary underline underline-offset-4 hover:decoration-2">
                        Sign in
                      </Link>
                    </p>
                  )}
                </>
              ) : (
                <Button size="xl" className="w-full" variant="outline" disabled>
                  Currently Unavailable
                </Button>
              )
            }
          />

          <div className="min-w-0 lg:col-start-1 lg:row-span-3 lg:row-start-1">
            <TrailerGallery photos={trailer.photos} name={formatTrailerAlt(trailer)} type={trailer.type} />
            <div className="mt-6 max-lg:hidden"><TrailerSpecs trailer={trailer} as="h2" /></div>
          </div>

          <div className="min-w-0 space-y-6">
            <div className="border-y border-maroon py-3">
              {isReefer && (
                <p className="text-[1.0625rem] font-bold">
                  {trailer.engineHourRate
                    ? `+ ${formatPrice(trailer.engineHourRate)} per reefer engine hour (billed separately)`
                    : "Reefer engine hours included"}
                </p>
              )}
              <p className="leading-relaxed">
                No mileage fees · {isReefer ? "Engine hours included" : "No hidden fees"} · Optional {formatCents(SERVICE_PLAN.monthlyCents)}/mo {SERVICE_PLAN.name.toLowerCase()} · Refundable deposit: one month's rent
              </p>
            </div>

            {trailer.description && <p className="text-[1.0625rem] leading-relaxed">{trailer.description}</p>}

            {features.length > 0 && (
              <div>
                <h3 className="lettering border-b-[3px] border-maroon pb-1.5 text-[1.625rem]">Features</h3>
                <ul className="mt-1.5 text-[1.0625rem]">
                  {features.map((f, i) => (
                    <li key={i} className="flex gap-2.5 py-1.5 leading-snug">
                      <span aria-hidden="true" className="mt-2.5 h-[3px] w-[18px] shrink-0 bg-rule" />
                      {f}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="lg:hidden"><TrailerSpecs trailer={trailer} as="h2" /></div>
          </div>
        </div>
      </div>

      {isAvailable && (
        <Band>
          <SectionHeading title={name} />
          <div className="mx-auto max-w-xl text-center">
            <p className="mb-3 font-label text-[1.6875rem] leading-tight tracking-[0.03em]">
              <span className="font-display tracking-normal">{formatPrice(trailer.priceMonthly)}</span> a month
            </p>
            <Button variant="rent" size="xl" className="min-h-[66px] w-full text-[2.125rem]" onClick={rent} disabled={authLoading}>
              Rent this trailer
            </Button>
          </div>
        </Band>
      )}
      </main>

      <Footer rule={!isAvailable} />
    </div>
  );
}
