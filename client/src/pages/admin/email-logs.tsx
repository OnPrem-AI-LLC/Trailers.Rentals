import { useEffect } from "react";
import { useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { AdminPage, EmptyState, TH } from "@/components/admin/kit";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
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

  const statusBadge = (status: string) => {
    if (status === "sent") return <Badge variant="success">Sent</Badge>;
    if (status === "failed") return <Badge variant="destructive">Failed</Badge>;
    return <Badge variant="secondary">Skipped</Badge>;
  };

  return (
    <AdminPage title="Email Logs" lead="All outbound emails sent by the system" footer={false}>
      <div className="relative mb-5">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          placeholder="Search recipient, subject, or template..."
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
          <div className="overflow-x-auto">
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
                    <td className="px-3 py-2">{statusBadge(log.status)}</td>
                    <td className="max-w-[170px] truncate px-3 py-2 text-muted-foreground" title={log.sender ?? undefined}>{log.sender ?? "—"}</td>
                    <td className="max-w-[190px] truncate px-3 py-2" title={log.recipient}>{log.recipient}</td>
                    <td className="whitespace-nowrap px-3 py-2">{log.template}</td>
                    <td className="hidden max-w-[240px] truncate px-3 py-2 md:table-cell" title={log.subject}>{log.subject}</td>
                    <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground lg:table-cell">
                      {log.entityType ? `${log.entityType}: ${log.entityId?.slice(-8) ?? "—"}` : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                      {new Date(log.sentAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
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
