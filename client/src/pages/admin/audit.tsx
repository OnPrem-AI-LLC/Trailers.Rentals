import { useState, useCallback, useEffect } from "react";
import { useLocation, Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { AdminPage, TH, humanize, type StatusVariant } from "@/components/admin/kit";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ChevronLeft, Search, User, Filter, ChevronRight, RefreshCcw } from "lucide-react";

interface AuditLog {
  id: string;
  userId: string | null;
  actorName: string;
  actionType: string;
  entityType: string | null;
  entityId: string | null;
  description: string;
  metadata: string | null;
  ipAddress: string | null;
  isAdminEntry: boolean;
  createdAt: string;
}

interface AuditResponse {
  logs: AuditLog[];
  total: number;
}

interface UserRow {
  id: string;
  firstName: string | null;
  lastName: string | null;
  username: string;
  role: string;
}

const ACTION_TYPE_LABELS: Record<string, string> = {
  create_trailer: "Create Trailer",
  update_trailer: "Update Trailer",
  retire_trailer: "Retire Trailer",
  restore_trailer: "Restore Trailer",
  application_submitted: "Application Submitted",
  application_approved: "Application Approved",
  application_rejected: "Application Rejected",
  application_needs_info: "More Info Requested",
  rental_created: "Rental Created",
  rental_activated: "Rental Activated",
  rental_status_changed: "Status Changed",
  rental_cancelled: "Rental Cancelled",
  rental_completed: "Rental Completed",
  company_edited_by_admin: "Company Edited",
  deposit_finalized_webhook: "First Payment (webhook)",
  deposit_finalized_client_callback: "First Payment (renter return)",
  deposit_finalized_admin_manual: "First Payment (admin)",
  deposit_refund_needed: "Deposit Refund Needed",
  unexpected_payment_received: "Payment Needs Refund",
  rental_activated_without_deposit: "Activated Without Payment",
  subscription_cancel_failed: "Subscription Cancel Failed",
  agreement_signed: "Agreement Signed",
  pickup_confirmed: "Pickup Confirmed",
  return_confirmed: "Return Confirmed",
  return_reported_by_renter: "Return Reported by Renter",
  return_report_cleared: "Return Report Cleared",
  return_notice_given: "Notice Given",
  notice_not_applied: "Notice Not Applied to Billing",
  pending_rate_applied: "New Price Signed",
  subscription_created_at_pickup: "Subscription Created at Pickup",
  engine_hours_submitted: "Engine Hours Submitted",
  engine_hours_manual_entry: "Engine Hours (admin)",
  engine_hours_requested: "Engine Hours Requested",
  engine_hours_billed: "Engine Hours Billed",
  document_deleted: "Document Removed",
  document_deleted_by_admin: "Document Removed (admin)",
  documents_reviewed_by_admin: "Documents Reviewed",
  signup_replaced: "Sign-Up Replaced",
  unconfirmed_account_expired: "Unconfirmed Account Removed",
  admin_reset_refused: "Admin Password Reset Refused",
  admin_password_set_from_server: "Admin Password Set From Server",
  admin_invite_cancelled: "Invite Cancelled",
  site_content_edited: "Site Text Edited",
  note_added: "Note Added",
  note_deleted: "Note Deleted",
  email_verified: "Email Confirmed",
  rental_message_sent: "Message Sent",
  subscription_creation_failed: "Subscription Failed",
  subscription_created_by_admin: "Subscription Created",
  subscription_cancelled: "Subscription Cancelled",
  admin_invoice_created: "Invoice Created",
  admin_user_invited: "User Invited",
  admin_user_deactivated: "User Deactivated",
  admin_user_reactivated: "User Reactivated",
  admin_account_activated: "Admin Account Activated",
  account_registered: "Account Registered",
  safer_refreshed: "FMCSA SAFER Refreshed",
  rental_updated_by_admin: "Rental Updated",
  rental_cancel_scheduled: "Cancellation Scheduled",
  rental_deleted: "Rental Deleted",
  rental_archived: "Rental Archived",
  rental_unarchived: "Rental Unarchived",
  deposit_settled: "Deposit Settled",
  trailer_swapped: "Trailer Swapped",
  agreement_email_sent: "Agreement Sent",
  payment_link_sent: "Payment Link Sent",
  invite_resent: "Invite Resent",
  billing_ended_trailer_out: "Billing Ended, Trailer Out",
  trailer_reserved: "Trailer Reserved",
  reservation_ended: "Reserve Fee Refunded",
  reserve_extended: "Reservation Extended",
  reserve_reminder_sent: "Reservation Reminder Sent",
  reserve_lapsed: "Reservation Ended Unpaid",
  cancel_requested_by_renter: "Cancellation Requested by Renter",
  cancel_request_cleared: "Cancellation Request Cleared",
  rental_refunded: "Refunded Before Pickup",
  cancel_refund_failed: "Refund Failed",
  monthly_refund_needed: "Monthly Payments to Refund",
  recurring_payment_received: "Monthly Payment Received",
  recurring_payment_failed: "Payment Failed",
  payment_overdue_cleared: "Overdue Payment Cleared",
  invoice_paid: "One-Off Invoice Paid",
  stripe_refund_recorded: "Refund Recorded",
  stripe_refund_failed: "Refund Failed",
  refund_exceeds_deposit: "Refund Above Deposit",
  first_payment_refunded: "First Payment Refunded",
  stripe_dispute_opened: "Dispute Opened",
  stripe_dispute_closed: "Dispute Closed",
  unmatched_stripe_event: "Stripe Event Without Rental",
  subscription_ended_by_stripe: "Billing Ended by Stripe",
  subscription_on_closed_rental: "Billing on Closed Rental",
  application_deleted: "Application Deleted",
  application_archived: "Application Archived",
  application_unarchived: "Application Unarchived",
};

const KNOWN_ENTITY_TYPES = ["trailer", "rental", "rental_application", "company", "user"];

const ENTITY_VARIANT: Record<string, StatusVariant> = {
  trailer: "info",
  rental: "success",
  rental_application: "warning",
};

/** "Dec 22 09:47 PM" */
function stamp(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`;
}

const PAGE_SIZE = 50;

function buildParams(opts: {
  actionType: string;
  entityType: string;
  userId: string;
  from: string;
  to: string;
  search: string;
  page: number;
}): string {
  const p = new URLSearchParams();
  p.set("limit", String(PAGE_SIZE));
  p.set("offset", String(opts.page * PAGE_SIZE));
  if (opts.actionType !== "all") p.set("actionType", opts.actionType);
  if (opts.entityType !== "all") p.set("entityType", opts.entityType);
  if (opts.userId !== "all") p.set("userId", opts.userId);
  if (opts.from) p.set("from", opts.from);
  if (opts.to) p.set("to", opts.to);
  if (opts.search.trim()) p.set("search", opts.search.trim());
  return p.toString();
}

export default function AdminAuditPage() {
  const [, navigate] = useLocation();
  const { user, isLoading: authLoading } = useAuth();
  const [search, setSearch] = useState("");
  const [filterAction, setFilterAction] = useState("all");
  const [filterEntity, setFilterEntity] = useState("all");
  const [filterActor, setFilterActor] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(0);

  useEffect(() => {
    if (authLoading) return;
    if (!user || user.role !== "admin") navigate(loginPath());
  }, [user, authLoading, navigate]);

  const isAdmin = !!user && user.role === "admin";

  const params = buildParams({
    actionType: filterAction,
    entityType: filterEntity,
    userId: filterActor,
    from: fromDate,
    to: toDate,
    search,
    page,
  });

  const { data, isLoading, refetch, isFetching } = useQuery<AuditResponse>({
    queryKey: ["/api/admin/audit", params],
    queryFn: async () => {
      const res = await fetch(`/api/admin/audit?${params}`);
      if (!res.ok) throw new Error("Failed to load audit logs");
      return res.json();
    },
    staleTime: 30000,
    enabled: isAdmin,
  });

  const { data: usersData } = useQuery<UserRow[]>({
    queryKey: ["/api/admin/users"],
    staleTime: 60000,
    enabled: isAdmin,
  });

  const resetPage = useCallback(() => setPage(0), []);

  const totalPages = Math.ceil((data?.total ?? 0) / PAGE_SIZE);
  const hasFilters = search.trim() || filterAction !== "all" || filterEntity !== "all" || filterActor !== "all" || fromDate || toDate;

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  return (
    <AdminPage
      title="Audit Log"
      lead={`${data?.total ?? 0} total entries`}
      actions={
        <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isFetching}>
          <RefreshCcw className={isFetching ? "animate-spin" : ""} /> Refresh
        </Button>
      }
    >
        {/* Filters */}
        <div className="mb-5 space-y-2 border-2 border-maroon bg-card p-3">
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <div className="relative col-span-2 min-w-[200px] flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={e => { setSearch(e.target.value); resetPage(); }}
                placeholder="Search description..."
                aria-label="Search description"
                className="pl-9 md:h-9"
              />
            </div>
            <Select value={filterAction} onValueChange={v => { setFilterAction(v); resetPage(); }}>
              <SelectTrigger className="w-full sm:w-[230px] md:h-9 [&>span]:mr-auto" aria-label="Filter by action">
                <Filter className="mr-1.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <SelectValue placeholder="Filter by action" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Actions</SelectItem>
                {Object.entries(ACTION_TYPE_LABELS).map(([k, v]) => (
                  <SelectItem key={k} value={k}>{v}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={filterEntity} onValueChange={v => { setFilterEntity(v); resetPage(); }}>
              <SelectTrigger className="w-full sm:w-[170px] md:h-9" aria-label="Filter by entity">
                <SelectValue placeholder="Entity type" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Entities</SelectItem>
                {KNOWN_ENTITY_TYPES.map(e => (
                  <SelectItem key={e} value={e}>{e.replace(/_/g, " ")}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <Select value={filterActor} onValueChange={v => { setFilterActor(v); resetPage(); }}>
              <SelectTrigger className="w-full sm:w-[220px] md:h-9 [&>span]:mr-auto" aria-label="Filter by user">
                <User className="mr-1.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <SelectValue placeholder="Filter by user" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Users</SelectItem>
                {(usersData ?? []).map(u => (
                  <SelectItem key={u.id} value={u.id}>
                    {`${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.username}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="grid w-full grid-cols-2 items-end gap-2 sm:flex sm:w-auto sm:flex-wrap">
              <label className="flex min-w-0 flex-col gap-1 text-sm font-semibold sm:flex-row sm:items-center sm:gap-2">From
              <Input
                type="date"
                value={fromDate}
                onChange={e => { setFromDate(e.target.value); resetPage(); }}
                className="w-full min-w-0 px-2 max-sm:px-1.5 max-sm:text-[0.8125rem] sm:w-[10rem] md:h-9"
              />
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-sm font-semibold sm:flex-row sm:items-center sm:gap-2">To
              <Input
                type="date"
                value={toDate}
                onChange={e => { setToDate(e.target.value); resetPage(); }}
                className="w-full min-w-0 px-2 max-sm:px-1.5 max-sm:text-[0.8125rem] sm:w-[10rem] md:h-9"
              />
              </label>
              {hasFilters && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setSearch(""); setFilterAction("all"); setFilterEntity("all");
                    setFilterActor("all"); setFromDate(""); setToDate(""); setPage(0);
                  }}
                >
                  Clear
                </Button>
              )}
            </div>
            <span className="text-sm text-muted-foreground sm:ml-auto">
              {data ? `Showing ${Math.min(page * PAGE_SIZE + 1, data.total)}–${Math.min((page + 1) * PAGE_SIZE, data.total)} of ${data.total}` : ""}
            </span>
          </div>
        </div>

        {/* A table where it fits; on a phone each entry is three short lines. */}
        <div className="border-2 border-maroon bg-card">
          <ul className="divide-y divide-border md:hidden">
            {isLoading ? (
              <li className="space-y-2 p-3"><Skeleton className="h-12" /><Skeleton className="h-12" /></li>
            ) : (data?.logs ?? []).length === 0 ? (
              <li className="px-3 py-10 text-center text-sm text-muted-foreground">No audit log entries match your filters</li>
            ) : (data?.logs ?? []).map(log => (
              <li key={log.id} className="px-3 py-2.5 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[0.9375rem] font-bold">{ACTION_TYPE_LABELS[log.actionType] ?? humanize(log.actionType)}</span>
                  {log.entityType && <Badge variant={ENTITY_VARIANT[log.entityType] ?? "secondary"} className="shrink-0">{log.entityType.replace(/_/g, " ")}</Badge>}
                </div>
                <p className="mt-0.5 break-words">{log.description}</p>
                <p className="mt-0.5 text-[0.8125rem] text-muted-foreground">{stamp(log.createdAt)} · {log.actorName}{log.isAdminEntry ? " (admin)" : ""}</p>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b-2 border-maroon bg-secondary">
                  <th className={TH}>Timestamp</th>
                  <th className={TH}>Actor</th>
                  <th className={TH}>Action</th>
                  <th className={TH}>Description</th>
                  <th className={TH}>Entity</th>
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  Array.from({ length: 10 }).map((_, i) => (
                    <tr key={i} className="border-b border-border">
                      <td className="p-3"><Skeleton className="h-4 w-28" /></td>
                      <td className="p-3"><Skeleton className="h-4 w-24" /></td>
                      <td className="p-3"><Skeleton className="h-4 w-32" /></td>
                      <td className="p-3"><Skeleton className="h-4 w-64" /></td>
                      <td className="p-3"><Skeleton className="h-4 w-20" /></td>
                    </tr>
                  ))
                ) : (data?.logs ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-center py-12 text-muted-foreground">
                      No audit log entries match your filters
                    </td>
                  </tr>
                ) : (data?.logs ?? []).map(log => (
                  <tr key={log.id} className="border-b border-border align-top last:border-0 hover:bg-secondary">
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">
                      {stamp(log.createdAt)}
                    </td>
                    <td className="max-w-[190px] truncate px-3 py-2" title={log.actorName}>{log.actorName}{log.isAdminEntry && <span className="text-muted-foreground"> (admin)</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-bold">{ACTION_TYPE_LABELS[log.actionType] ?? humanize(log.actionType)}</td>
                    <td className="min-w-[260px] px-3 py-2">{log.description}</td>
                    <td className="px-3 py-2">
                      {log.entityType && (
                        <Badge variant={ENTITY_VARIANT[log.entityType] ?? "secondary"}>{log.entityType.replace(/_/g, " ")}</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t-2 border-maroon p-3">
              <span className="text-sm">Page {page + 1} of {totalPages}</span>
              <div className="flex gap-2">
                <Button size="icon" variant="outline" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(p => p - 1)}>
                  <ChevronLeft />
                </Button>
                <Button size="icon" variant="outline" aria-label="Next page" disabled={page >= totalPages - 1} onClick={() => setPage(p => p + 1)}>
                  <ChevronRight />
                </Button>
              </div>
            </div>
          )}
        </div>
    </AdminPage>
  );
}
