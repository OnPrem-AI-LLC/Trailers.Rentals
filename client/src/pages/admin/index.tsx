import { useEffect } from "react";
import { useLocation, Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { Panel } from "@/components/brand";
import { AdminPage, StatTile, type StatusVariant } from "@/components/admin/kit";
import WaitingQueue from "@/components/admin/waiting-queue";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Plus, LogOut, Users } from "lucide-react";

interface DashboardSummary {
  totalTrailers: number;
  availableTrailers: number;
  rentedTrailers: number;
  pendingApplications: number;
  activeRentals: number;
  mrr: number;
  pendingPickups: number;
  utilizationRate: number;
}

interface QuickLinkCardProps {
  title: string;
  description: string;
  href: string;
  cta: string;
  badge?: string;
  badgeVariant?: StatusVariant;
  action?: { label: string; href: string; icon: React.ElementType };
}

function QuickLinkCard({ title, description, href, cta, badge, badgeVariant = "secondary", action }: QuickLinkCardProps) {
  return (
    <Panel
      title={title}
      action={badge && <Badge variant={badgeVariant}>{badge}</Badge>}
      className="flex flex-col p-4 sm:p-4"
    >
      <p className="mb-4 flex-1 text-sm">{description}</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm" className="flex-1"><Link href={href}>{cta}</Link></Button>
        {action && (
          <Button asChild size="sm" className="flex-1"><Link href={action.href}><action.icon /> {action.label}</Link></Button>
        )}
      </div>
    </Panel>
  );
}

export default function AdminPortal() {
  const { user, isLoading: authLoading, logout } = useAuth();
  const [, navigate] = useLocation();

  useEffect(() => {
    if (authLoading) return;
    if (!user) navigate(loginPath());
    else if (user.role !== "admin") navigate("/dashboard");
  }, [user, authLoading, navigate]);

  const { data: summary, isLoading } = useQuery<DashboardSummary>({
    queryKey: ["/api/admin/dashboard"],
    refetchOnMount: "always",
    enabled: !!user && user.role === "admin",
    queryFn: async () => {
      const res = await fetch("/api/admin/dashboard", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load dashboard");
      return res.json();
    },
  });

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  return (
    <AdminPage
      title="Dashboard"
      back={{ href: "/", label: "Website" }}
      actions={
        <Button variant="outline" size="sm" onClick={() => logout().then(() => navigate("/"))}>
          <LogOut /> Sign out
        </Button>
      }
    >
        <WaitingQueue />

        {/* Stats row */}
        {isLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
            {[1, 2, 3, 4, 5, 6].map(i => <Skeleton key={i} className="h-24" />)}
          </div>
        ) : summary ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
            <StatTile label="Monthly Revenue" value={`$${(summary.mrr / 100).toLocaleString()}`} highlight />
            <StatTile label="Active Rentals" value={summary.activeRentals} />
            <StatTile label="Available Trailers" value={summary.availableTrailers} highlight={summary.availableTrailers > 0} />
            <StatTile label="Utilization" value={`${summary.utilizationRate}%`} />
            <StatTile label="Pending Apps" value={summary.pendingApplications} highlight={summary.pendingApplications > 0} />
            <StatTile label="Pending Pickups" value={summary.pendingPickups} highlight={summary.pendingPickups > 0} sub="Active, no QR scan yet" />
          </div>
        ) : null}

        {/* Quick action grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <QuickLinkCard
            title="Trailer Inventory"
            description="Manage your fleet — add units, update status, upload photos, set pricing."
            href="/admin/inventory"
            cta="View Inventory"
            badge={summary ? `${summary.totalTrailers} total` : undefined}
            action={{ label: "Add Trailer", href: "/admin/inventory/new", icon: Plus }}
          />

          <QuickLinkCard
            title="Rental Applications"
            description="Review incoming applications, check FMCSA SAFER data, approve or deny."
            href="/admin/requests"
            cta="View Applications"
            badge={summary?.pendingApplications ? `${summary.pendingApplications} pending` : undefined}
            badgeVariant="warning"
          />

          <QuickLinkCard
            title="Rentals & Payments"
            description="View all rental contracts, manage billing, generate QR codes, review Stripe history."
            href="/admin/rentals"
            cta="Manage Rentals"
            badge={summary?.activeRentals ? `${summary.activeRentals} active` : undefined}
            badgeVariant="success"
          />

          <QuickLinkCard
            title="Engine Hours"
            description="Log reefer engine-hour readings for maintenance scheduling. Hours are included in the rate; billing applies only to a unit with an hourly rate set."
            href="/admin/rentals"
            cta="Go to Rentals → Engine Hours"
          />

          <QuickLinkCard
            title="QR Pickup & Return"
            description="Generate QR codes for trailer pickup and return confirmation. Track scan status."
            href="/admin/rentals"
            cta="Go to Rentals → QR Codes"
          />

          <QuickLinkCard
            title="FMCSA SAFER Lookup"
            description="Look up any carrier in the FMCSA database by DOT or MC number."
            href="/admin/fmcsa"
            cta="Open FMCSA Lookup"
          />

          <QuickLinkCard
            title="Driver Applications"
            description="Review incoming driver job applications, update status, and add internal notes."
            href="/admin/driver-applications"
            cta="View Applications"
          />

          <QuickLinkCard
            title="Audit Log"
            description="Full trail of every admin action — approvals, edits, billing events, status changes."
            href="/admin/audit"
            cta="View Audit Log"
          />

          <QuickLinkCard
            title="User Management"
            description="Invite admin accounts, deactivate users, and view all platform users."
            href="/admin/users"
            cta="Manage Users"
          />

          <QuickLinkCard
            title="Contact Inquiries"
            description="Review messages from the website contact form. Mark as read or replied."
            href="/admin/contacts"
            cta="View Contacts"
          />

          <QuickLinkCard
            title="Content Management"
            description="Manage customer testimonials shown on the website."
            href="/admin/content"
            cta="Manage Content"
          />

          <QuickLinkCard
            title="Email Logs"
            description="View all outbound emails sent by the platform including invites, reminders, and notifications."
            href="/admin/email-logs"
            cta="View Email Logs"
          />

          <QuickLinkCard
            title="Job Listings"
            description="Create, edit, and deactivate open driving positions shown on the public Jobs page."
            href="/admin/jobs"
            cta="Manage Job Listings"
          />
        </div>
    </AdminPage>
  );
}
