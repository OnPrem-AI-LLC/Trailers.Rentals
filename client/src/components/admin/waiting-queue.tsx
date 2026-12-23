import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { CheckCircle, ChevronRight, ListTodo } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { COMPANY } from "@shared/constants";

interface QueueGroup {
  key: string;
  title: string;
  dateLabel: "since" | "ends";
  items: { id: string; label: string; detail: string; href: string; date: string | null }[];
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: COMPANY.timeZone });

function when(group: QueueGroup, date: string | null): string {
  if (!date) return "";
  if (group.dateLabel === "ends") return `${new Date(date) < new Date() ? "ended" : "ends"} ${day(date)}`;
  return `since ${day(date)}`;
}

export default function WaitingQueue() {
  const { data, isLoading, isError } = useQuery<QueueGroup[]>({ queryKey: ["/api/admin/queue"], refetchOnMount: "always" });
  if (isLoading) return <Skeleton className="h-32 rounded-xl mb-10" />;
  const groups = data?.filter((g) => g.items.length > 0) ?? [];
  const total = groups.reduce((n, g) => n + g.items.length, 0);

  return (
    <section className="bg-card border border-border rounded-xl p-5 mb-10" aria-labelledby="waiting-title">
      <div className="flex items-center gap-2 mb-4">
        <ListTodo className="w-4 h-4 text-primary" />
        <h2 id="waiting-title" className="font-bold">Waiting on you</h2>
        {total > 0 && <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-primary/15 text-primary">{total}</span>}
      </div>
      {isError ? (
        <p className="text-sm text-red-400">This list could not be loaded. Reload the page.</p>
      ) : total === 0 ? (
        <p className="text-sm text-muted-foreground flex items-center gap-2"><CheckCircle className="w-4 h-4 text-green-400" /> Nothing is waiting.</p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-5">
          {groups.map((g) => (
            <div key={g.key}>
              <h3 className="text-xs font-bold text-muted-foreground mb-1.5">{g.title} ({g.items.length})</h3>
              <ul>
                {g.items.map((item) => (
                  <li key={item.id}>
                    <Link href={item.href} className="flex items-center gap-2 py-1.5 text-sm hover:text-primary">
                      <span className="flex-1 min-w-0 truncate">
                        <span className="font-semibold">{item.label}</span>
                        <span className="text-muted-foreground"> · {item.detail}</span>
                      </span>
                      <span className="text-xs text-muted-foreground flex-shrink-0">{when(g, item.date)}</span>
                      <ChevronRight className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
