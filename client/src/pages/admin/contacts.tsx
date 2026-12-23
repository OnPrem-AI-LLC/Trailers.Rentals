import { useState, useEffect } from "react";
import { useLocation, Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { AdminPage, EmptyState, INSET, RULED, type StatusVariant } from "@/components/admin/kit";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Mail, Phone, CheckCheck } from "lucide-react";
import type { Contact } from "@shared/schema";

const STATUS_VARIANT: Record<string, StatusVariant> = {
  new: "warning",
  read: "secondary",
  replied: "success",
};

const STATUS_LABELS: Record<string, string> = {
  new: "New",
  read: "Read",
  replied: "Replied",
};

export default function AdminContactsPage() {
  const [, navigate] = useLocation();
  const { user, isLoading: authLoading } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [filterStatus, setFilterStatus] = useState("all");
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user || user.role !== "admin") navigate(loginPath());
  }, [user, authLoading, navigate]);

  const isAdmin = !!user && user.role === "admin";

  const { data: contacts = [], isLoading } = useQuery<Contact[]>({
    queryKey: ["/api/admin/contacts", filterStatus],
    queryFn: async () => {
      const params = filterStatus !== "all" ? `?status=${filterStatus}` : "";
      const res = await fetch(`/api/admin/contacts${params}`);
      if (!res.ok) throw new Error("Failed to load contacts");
      return res.json();
    },
    enabled: isAdmin,
  });

  const statusMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      apiRequest("PATCH", `/api/admin/contacts/${id}/status`, { status }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/contacts"] });
      toast({ title: "Status updated" });
    },
  });

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  const newCount = contacts.filter((c) => c.status === "new").length;

  // Unanswered first, then the newest.
  const sorted = [...contacts].sort((a, b) =>
    Number(b.status === "new") - Number(a.status === "new") || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return (
    <AdminPage
      title="Contact Inquiries"
      actions={
        <>
          {newCount > 0 && <Badge variant="warning" className="self-center">{newCount} new</Badge>}
          <Select value={filterStatus} onValueChange={setFilterStatus}>
            <SelectTrigger className="w-40" aria-label="Filter by status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All contacts</SelectItem>
              <SelectItem value="new">New</SelectItem>
              <SelectItem value="read">Read</SelectItem>
              <SelectItem value="replied">Replied</SelectItem>
            </SelectContent>
          </Select>
        </>
      }
    >
      {isLoading ? (
        <div className="space-y-2">
          {[1, 2, 3].map((i) => <Skeleton key={i} className="h-20 w-full" />)}
        </div>
      ) : contacts.length === 0 ? (
        <EmptyState title="No contact inquiries yet." />
      ) : (
        <div className={RULED}>
          {sorted.map((contact) => (
            <div key={contact.id} className={contact.status === "new" ? "border-l-8 border-l-maroon" : ""}>
              {/* Summary row */}
              <button
                className="flex w-full items-start gap-4 px-4 py-3 text-left hover:bg-secondary focus-visible:-outline-offset-2"
                aria-expanded={expanded === contact.id}
                onClick={() => setExpanded(expanded === contact.id ? null : contact.id)}
              >
                <div className="min-w-0 flex-1">
                  <div className="mb-0.5 flex flex-wrap items-center gap-2">
                    <span className="font-bold">{contact.name}</span>
                    <Badge variant={STATUS_VARIANT[contact.status] ?? "secondary"}>{STATUS_LABELS[contact.status]}</Badge>
                  </div>
                  <p className="truncate text-sm font-semibold">{contact.subject}</p>
                  <p className="truncate text-sm text-muted-foreground">{contact.message}</p>
                  <p className="truncate text-[0.8125rem]">{[contact.email, contact.phone].filter(Boolean).join(" · ")}</p>
                </div>
                <span className="shrink-0 text-[0.8125rem] text-muted-foreground">{new Date(contact.createdAt).toLocaleDateString()}</span>
              </button>

              {/* Expanded detail */}
              {expanded === contact.id && (
                <div className="border-t border-border px-4 pb-4">
                  <div className="flex flex-wrap gap-x-6 py-2 text-sm">
                    <a href={`mailto:${contact.email}`} className="inline-flex min-h-11 items-center gap-2 break-all font-semibold text-primary underline underline-offset-4">
                      <Mail className="h-4 w-4 shrink-0" /> {contact.email}
                    </a>
                    {contact.phone && (
                      <a href={`tel:${contact.phone}`} className="inline-flex min-h-11 items-center gap-2 font-semibold text-primary underline underline-offset-4">
                        <Phone className="h-4 w-4 shrink-0" /> {contact.phone}
                      </a>
                    )}
                  </div>
                  <p className={`mb-4 whitespace-pre-wrap break-words text-[0.9375rem] leading-relaxed ${INSET}`}>{contact.message}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm text-muted-foreground">Mark as:</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => statusMut.mutate({ id: contact.id, status: "read" })}
                      disabled={contact.status === "read" || statusMut.isPending}
                    >
                      Read
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => statusMut.mutate({ id: contact.id, status: "replied" })}
                      disabled={contact.status === "replied" || statusMut.isPending}
                    >
                      <CheckCheck /> Replied
                    </Button>
                    <Button asChild size="sm" className="sm:ml-auto">
                      <a href={`mailto:${contact.email}?subject=Re: ${encodeURIComponent(contact.subject)}`}><Mail /> Reply via Email</a>
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </AdminPage>
  );
}
