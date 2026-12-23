import type { ReactNode } from "react";
import { RateLine } from "@/components/brand";
import { CANCELLATION_NOTICE_DAYS, renewalTerms } from "@shared/renewal";
import { formatCents } from "@shared/pricing";

/**
 * What a renter agrees to before monthly billing starts: when the first charge
 * falls (children), the three facts, then the full terms. The terms are what
 * consent is given to, so they stay in ordinary ink at a reading size.
 */
export default function RenewalTerms({ monthlyRate, servicePlanMonthly, children }: { monthlyRate: number; servicePlanMonthly: number; children: ReactNode }) {
  return (
    <div>
      <p className="text-[1.0625rem] font-bold leading-snug">{children}</p>
      <dl className="my-3 border-y border-brass py-1">
        <RateLine label="Monthly charge">{formatCents(monthlyRate + servicePlanMonthly)}</RateLine>
        <RateLine label="Renews on">Same day each month</RateLine>
        <RateLine label="To cancel">{CANCELLATION_NOTICE_DAYS} days' notice</RateLine>
      </dl>
      <p className="text-[0.9375rem] leading-relaxed">
        <span className="font-bold">Automatic monthly billing.</span> {renewalTerms(monthlyRate, servicePlanMonthly)}
      </p>
    </div>
  );
}
