import { useEffect } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { AdminPage, EmailStatusBadge, EmptyState, TH, humanize } from "@/components/admin/kit";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { useState } from "react";
import { Search } from "lucide-react";
import type { EmailLog } from "@shared/schema";

export default function AdminEmailLogsPage() {
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!authLoading && (!user || user.role !== "admin")) navigate(loginPath());
  }, [authLoading, user, navigate]);

  const { data: logs = [], isLoading } = useQuery<EmailLog[]>({
    queryKey: ["/api/admin/email-logs"],
    enabled: !!user && user.role === "admin",
  });

  if (authLoading || !user) return <div className="min-h-screen bg-background flex items-center justify-center"><Skeleton className="h-8 w-48" /></div>;
  if (user.role !== "admin") return null;

  const filtered = search
    ? logs.filter((l) =>
        l.recipient.toLowerCase().includes(search.toLowerCase()) ||
        (l.sender ?? "").toLowerCase().includes(search.toLowerCase()) ||
        l.subject.toLowerCase().includes(search.toLowerCase()) ||
        l.template.toLowerCase().includes(search.toLowerCase())
      )
    : logs;

  const sentAt = (log: EmailLog) => new Date(log.sentAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  // The usual sender is not worth a line on a phone; another one is.
  const usualSender = logs[0]?.sender;
  const about = (log: EmailLog) => {
    if (!log.entityType) return null;
    const label = `${humanize(log.entityType)}${log.entityId ? ` #${log.entityId.slice(-8).toUpperCase()}` : ""}`;
    const section = { rental: "rentals", rental_application: "requests" }[log.entityType];
    return section && log.entityId
      ? <Link href={`/admin/${section}/${log.entityId}`} className="font-semibold text-primary underline underline-offset-4">{label}</Link>
      : label;
  };

  return (
    <AdminPage title="Email Logs" lead="All outbound emails sent by the system">
      <div className="relative mb-5">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          placeholder="Search recipient, subject, template"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-9"
        />
      </div>

      {isLoading ? (
        <div className="space-y-2">
          {[...Array(5)].map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState title={search ? "No emails match your search" : "No email logs yet"}>
          {!search && "Emails will appear here once the system starts sending them."}
        </EmptyState>
      ) : (
        <div className="border-2 border-maroon bg-card">
          <ul className="divide-y divide-border md:hidden">
            {filtered.map((log) => (
              <li key={log.id} className="px-3 py-2.5 text-sm">
                <div className="flex items-start gap-2">
                  <EmailStatusBadge status={log.status} />
                  <span className="min-w-0 break-words text-[0.9375rem] font-bold leading-snug">{log.subject}</span>
                </div>
                <p className="mt-1 break-all">To {log.recipient}</p>
                {log.sender && log.sender !== usualSender && <p className="break-all text-muted-foreground">From {log.sender}</p>}
                <p className="text-[0.8125rem] text-muted-foreground">{humanize(log.template)} · {sentAt(log)}</p>
                {log.entityType && <p className="py-1.5">{about(log)}</p>}
                {log.error && <p className="break-words text-[0.8125rem] font-semibold">{log.error}</p>}
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b-2 border-maroon bg-secondary">
                  <th className={TH}>Status</th>
                  <th className={TH}>From</th>
                  <th className={TH}>To</th>
                  <th className={TH}>Template</th>
                  <th className={`${TH} hidden md:table-cell`}>Subject</th>
                  <th className={`${TH} hidden lg:table-cell`}>Entity</th>
                  <th className={TH}>Sent At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((log) => (
                  <tr key={log.id} className="hover:bg-secondary">
                    <td className="px-3 py-2"><EmailStatusBadge status={log.status} />{log.error && <p className="mt-1 max-w-[150px] text-xs font-semibold">{log.error}</p>}</td>
                    <td className="max-w-[170px] truncate px-3 py-2 text-muted-foreground" title={log.sender ?? undefined}>{log.sender ?? "—"}</td>
                    <td className="max-w-[190px] truncate px-3 py-2" title={log.recipient}>{log.recipient}</td>
                    <td className="whitespace-nowrap px-3 py-2">{humanize(log.template)}</td>
                    <td className="hidden max-w-[240px] truncate px-3 py-2 md:table-cell" title={log.subject}>{log.subject}</td>
                    <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground lg:table-cell">
                      {about(log) ?? "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                      {sentAt(log)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filtered.length >= 200 && (
            <p className="border-t border-border bg-secondary px-3 py-2 text-sm text-muted-foreground">Showing latest 200 email logs.</p>
          )}
        </div>
      )}
    </AdminPage>
  );
}
