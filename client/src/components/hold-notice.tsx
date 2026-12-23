import { useEffect, useState } from "react";
import { Notice } from "@/components/brand";
import { yardClock } from "@shared/constants";
import { firstPaymentDueCents, formatCents, type PricedRental } from "@shared/pricing";

/** "1 day 3 hours", "2 hours 14 minutes", "less than a minute". */
function timeLeft(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  const unit = (n: number, name: string) => (n > 0 ? `${n} ${name}${n === 1 ? "" : "s"}` : "");
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60);
  const parts = days ? [unit(days, "day"), unit(hours, "hour")] : [unit(hours, "hour"), unit(minutes % 60, "minute")];
  return parts.filter(Boolean).join(" ") || "less than a minute";
}

/** A reserved trailer: until when it is held, how long that is, and what is left to pay. */
export default function HoldNotice({ rental, until, serverNow, onEnd, className }: {
  rental: PricedRental;
  until: Date | string;
  /** The server's clock when it answered; the browser's own is used without it. */
  serverNow?: string;
  onEnd?: () => void;
  className?: string;
}) {
  const [offset] = useState(() => (serverNow ? new Date(serverNow).getTime() - Date.now() : 0));
  const [now, setNow] = useState(() => Date.now() + offset);
  const left = new Date(until).getTime() - now;
  const over = left <= 0;
  useEffect(() => {
    if (over) {
      onEnd?.();
      return;
    }
    const timer = setInterval(() => setNow(Date.now() + offset), 1000 * 15);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [over, offset]);

  return (
    <Notice tone={over ? "warning" : "info"} className={className} title={over ? "Reservation ended" : `Trailer reserved: ${timeLeft(left)} left`}>
      {over
        ? `The trailer was held until ${yardClock(until)}.`
        : `Pay the remaining ${formatCents(firstPaymentDueCents(rental))} by ${yardClock(until)}. If you do not, the rental is cancelled, the trailer is released and the ${formatCents(rental.reserveFeeAmount ?? 0)} reserve fee is not refunded.`}
    </Notice>
  );
}
