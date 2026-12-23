import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { CheckCircle, ChevronRight } from "lucide-react";
import { Panel } from "@/components/brand";
import { Skeleton } from "@/components/ui/skeleton";
import { COMPANY } from "@shared/constants";

export interface QueueGroup {
  key: string;
  title: string;
  dateLabel: "since" | "ends";
  items: { id: string; label: string; detail: string; href: string; cancelHref?: string; date: string | null }[];
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: COMPANY.timeZone });

function when(group: QueueGroup, date: string | null): string {
  if (!date) return "";
  if (group.dateLabel === "ends") return `${new Date(date) < new Date() ? "ended" : "ends"} ${day(date)}`;
  const days = Math.floor((Date.now() - new Date(date).getTime()) / (24 * 60 * 60 * 1000));
  return `since ${day(date)}${days > 0 ? `, ${days} day${days === 1 ? "" : "s"}` : ""}`;
}

export default function WaitingQueue() {
  const { data, isLoading, isError } = useQuery<QueueGroup[]>({ queryKey: ["/api/admin/queue"], refetchOnMount: "always" });
  if (isLoading) return <Skeleton className="mb-6 h-32" />;
  const groups = data?.filter((g) => g.items.length > 0) ?? [];
  const total = groups.reduce((n, g) => n + g.items.length, 0);

  return (
    <Panel title="Waiting on you" action={total > 0 && <span className="bg-maroon px-2.5 py-1 font-display text-2xl leading-none text-cream">{total}</span>} className="mb-6">
      {isError ? (
        <p className="text-[0.9375rem] font-semibold text-destructive">This list could not be loaded. Reload the page.</p>
      ) : total === 0 ? (
        <p className="flex items-center gap-2 text-[0.9375rem]"><CheckCircle className="h-5 w-5 text-success" /> Nothing is waiting.</p>
      ) : (
        <div className="grid grid-cols-1 gap-x-8 gap-y-5 md:grid-cols-2">
          {groups.map((g) => (
            <div key={g.key} className="min-w-0">
              <h3 className="mb-0.5 text-[0.9375rem]">{g.title} ({g.items.length})</h3>
              <ul className="divide-y divide-border border-y border-border">
                {g.items.map((item) => (
                  <li key={item.id} className="flex items-stretch">
                    <Link href={item.href} className="group flex min-h-11 min-w-0 flex-1 items-center gap-2 px-1 py-1.5 text-sm hover:bg-secondary focus-visible:-outline-offset-2 md:min-h-9">
                      <span className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-2">
                        <span className="block min-w-0 flex-1">
                          <span className="font-bold underline-offset-2 group-hover:underline">{item.label}</span>
                          <span className="text-muted-foreground"> · {item.detail}</span>
                        </span>
                        <span className="block shrink-0 text-[0.8125rem] font-semibold text-muted-foreground">{when(g, item.date)}</span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-primary" />
                    </Link>
                    {item.cancelHref && (
                      <Link href={item.cancelHref} aria-label={`Cancel the rental of ${item.label}`} className="flex min-h-11 items-center border-l border-border px-3 text-sm font-bold text-primary underline underline-offset-4 hover:bg-secondary focus-visible:-outline-offset-2 md:min-h-9">
                        Cancel
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
