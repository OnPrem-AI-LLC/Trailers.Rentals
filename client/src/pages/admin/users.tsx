import { useState, useEffect } from "react";
import { useLocation, Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { Notice, Panel } from "@/components/brand";
import { isAllowedAdminEmail, ADMIN_DOMAINS_TEXT } from "@shared/admin-email";
import { AdminPage, SUCCESS_OUTLINE } from "@/components/admin/kit";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Form, FormField, FormItem, FormLabel, FormControl, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Copy, Mail, Send, UserCheck, UserPlus, UserX } from "lucide-react";

interface AdminUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  isActive: boolean;
  invited: boolean;
  inviteExpiry: string | null;
  inviteCancelled: boolean;
  createdAt: string;
}

/** What the server says after an invite: the link only when the email did not go out. */
interface InviteSent {
  id: string;
  email: string;
  emailSent: boolean;
  inviteLink?: string;
}

const inviteSchema = z.object({
  email: z.string().email("Valid email required"),
  firstName: z.string().min(1, "First name required"),
  lastName: z.string().min(1, "Last name required"),
  role: z.enum(["admin", "renter"]),
}).refine((d) => d.role !== "admin" || isAllowedAdminEmail(d.email), {
  path: ["email"], message: `An admin account must use an address at ${ADMIN_DOMAINS_TEXT}.`,
});
type InviteForm = z.infer<typeof inviteSchema>;

export default function AdminUsersPage() {
  const [, navigate] = useLocation();
  const { user: currentUser, isLoading: authLoading } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showInvite, setShowInvite] = useState(false);

  useEffect(() => {
    if (authLoading) return;
    if (!currentUser || currentUser.role !== "admin") navigate(loginPath());
  }, [currentUser, authLoading, navigate]);

  const isAdmin = !!currentUser && currentUser.role === "admin";

  const { data: users, isLoading } = useQuery<AdminUser[]>({
    queryKey: ["/api/admin/users"],
    queryFn: async () => {
      const res = await fetch("/api/admin/users");
      if (!res.ok) throw new Error("Failed to load users");
      return res.json();
    },
    enabled: isAdmin,
  });

  // The account is made even when its email is refused, so that is said until it is dealt with.
  const [unsent, setUnsent] = useState<InviteSent | null>(null);
  const invited = (sent: InviteSent) => {
    if (sent.emailSent) toast({ title: "Invitation sent", description: `${sent.email} will receive a setup email.` });
    setUnsent((earlier) => (!sent.emailSent ? sent : earlier?.id === sent.id ? null : earlier));
  };
  const inviteFailed = (err: unknown) => toast({ title: "Not invited", description: serverMessage(err, "Please try again."), variant: "destructive" });
  const refreshUsers = () => queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });

  const inviteMut = useMutation({
    mutationFn: async (data: InviteForm): Promise<InviteSent> => (await apiRequest("POST", "/api/admin/users/invite", data)).json(),
    onSuccess: (sent) => {
      invited(sent);
      setShowInvite(false);
      form.reset();
    },
    onError: inviteFailed,
    onSettled: refreshUsers,
  });

  const resendMut = useMutation({
    mutationFn: async (id: string): Promise<InviteSent> => (await apiRequest("POST", `/api/admin/users/${id}/resend-invite`, {})).json(),
    onSuccess: invited,
    onError: inviteFailed,
    onSettled: refreshUsers,
  });

  const copyLink = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      toast({ title: "Link copied", description: "Send it only to the person you invited: it opens their account." });
    } catch {
      toast({ title: "Not copied", description: "Select the link and copy it by hand.", variant: "destructive" });
    }
  };

  const accountMut = useMutation({
    mutationFn: (u: AdminUser) => u.invited
      ? apiRequest("POST", `/api/admin/users/${u.id}/cancel-invite`, {})
      : apiRequest("PATCH", `/api/admin/users/${u.id}/deactivate`),
    onSuccess: (_res, u) => {
      setUnsent((earlier) => (earlier?.id === u.id ? null : earlier));
      toast({ title: u.invited ? "Invite cancelled" : "Account updated", description: u.invited ? "The link in the email no longer works." : undefined });
    },
    onError: (err: unknown) => toast({ title: "Not changed", description: serverMessage(err, "Please try again."), variant: "destructive" }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/users"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/companies"] });
    },
  });

  const inviteButton = (u: AdminUser) => (
    <Button size="sm" variant="outline" disabled={resendMut.isPending} onClick={() => resendMut.mutate(u.id)}>
      <Send /> {u.invited ? "Resend invite" : "Invite again"}
    </Button>
  );

  const accountButton = (u: AdminUser) => {
    const stops = u.isActive || u.invited;
    return (
      <Button
        size="sm"
        variant="outline"
        className={stops ? "" : SUCCESS_OUTLINE}
        disabled={accountMut.isPending}
        onClick={() => accountMut.mutate(u)}
      >
        {stops ? <UserX /> : <UserCheck />}
        {u.invited ? "Cancel invite" : u.isActive ? "Deactivate" : "Reactivate"}
      </Button>
    );
  };

  const form = useForm<InviteForm>({
    resolver: zodResolver(inviteSchema),
    defaultValues: { email: "", firstName: "", lastName: "", role: "admin" },
  });

  const admins = users?.filter(u => u.role === "admin") ?? [];
  const renters = users?.filter(u => u.role === "renter") ?? [];

  const accountPanel = (title: string, empty: string, list: AdminUser[]) => (
    <Panel title={title} action={<span className="lettering text-xl">{list.length}</span>} className="mb-6 pb-2 sm:p-5 sm:pb-2">
      <div className="-mt-4 divide-y divide-border">
        {isLoading ? (
          Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="my-3 h-10" />)
        ) : list.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>
        ) : list.map((u) => {
          const name = `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim();
          const expired = u.invited && !!u.inviteExpiry && new Date(u.inviteExpiry) < new Date();
          const status = u.isActive ? null : u.inviteCancelled ? "Invite cancelled" : expired ? "Invite expired" : u.invited ? "Invited" : "Inactive";
          return (
          <div key={u.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
            <div className="min-w-0 flex-1 basis-56">
              <div className="flex flex-wrap items-center gap-2">
                <span className="break-all font-bold">{name || u.email}</span>
                {u.id === currentUser?.id && <Badge>You</Badge>}
                {status && <Badge variant={u.invited ? "warning" : "destructive"}>{status}</Badge>}
                {u.role === "admin" && (u.isActive || u.invited) && !isAllowedAdminEmail(u.email) && <Badge variant="destructive">Outside address</Badge>}
              </div>
              <p className="mt-0.5 break-all text-sm text-muted-foreground">
                {name && `${u.email} · `}<span className="whitespace-nowrap">Added {new Date(u.createdAt).toLocaleDateString()}</span>
              </p>
            </div>
            {u.id !== currentUser?.id && (
              <div className="flex flex-wrap gap-2">
                {(u.invited || u.inviteCancelled) && inviteButton(u)}
                {!u.inviteCancelled && accountButton(u)}
              </div>
            )}
          </div>
          );
        })}
      </div>
    </Panel>
  );

  if (authLoading || !currentUser) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  return (
    <AdminPage
      title="User Management"
      actions={
        <Button size="sm" onClick={() => setShowInvite(!showInvite)}>
          {!showInvite && <UserPlus />} {showInvite ? "Cancel" : "Invite User"}
        </Button>
      }
    >
        {unsent && (
          <Notice tone="warning" title={`The invite email to ${unsent.email} could not be sent`} className="mb-6">
            <p>The account is ready and the reason is in the email log. Send the email again, or pass this link on yourself. It opens their account, so give it to nobody else.</p>
            <code className="my-3 block break-all bg-card px-2 py-1 text-[0.8125rem]">{unsent.inviteLink}</code>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={resendMut.isPending} onClick={() => resendMut.mutate(unsent.id)}><Send /> {resendMut.isPending ? "Sending…" : "Send again"}</Button>
              <Button size="sm" variant="outline" onClick={() => copyLink(unsent.inviteLink!)}><Copy /> Copy invite link</Button>
              <Button size="sm" variant="ghost" onClick={() => setUnsent(null)}>Dismiss</Button>
            </div>
          </Notice>
        )}

        {admins.some((u) => (u.isActive || u.invited) && !isAllowedAdminEmail(u.email)) && (
          <Notice tone="danger" title="An admin account uses an outside address" className="mb-6">
            Admin accounts belong at {ADMIN_DOMAINS_TEXT}. The password of any other cannot be reset by email, because whoever reads that mailbox could take the account over. Invite its owner at one of those addresses, then deactivate it.
          </Notice>
        )}

        {/* Invite form */}
        {showInvite && (
          <Panel title="Invite New User" className="mb-6">
            <Form {...form}>
              <form onSubmit={form.handleSubmit(data => inviteMut.mutate(data))} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FormField control={form.control} name="firstName" render={({ field }) => (
                  <FormItem>
                    <FormLabel>First Name</FormLabel>
                    <FormControl><Input {...field} placeholder="Jane" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                <FormField control={form.control} name="lastName" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Last Name</FormLabel>
                    <FormControl><Input {...field} placeholder="Smith" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                <FormField control={form.control} name="email" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl><Input {...field} type="email" placeholder="jane@example.com" /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                <FormField control={form.control} name="role" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Role</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="admin">Admin</SelectItem>
                        <SelectItem value="renter">Renter</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )} />
                <div className="sm:col-span-2">
                  <Button type="submit" disabled={inviteMut.isPending}>
                    <Mail />
                    {inviteMut.isPending ? "Sending…" : "Send Invitation"}
                  </Button>
                  <p className="mt-2 text-sm text-muted-foreground">
                    The invited user will receive an email with a 7-day setup link.
                  </p>
                </div>
              </form>
            </Form>
          </Panel>
        )}

        {accountPanel("Admin Accounts", "No admin accounts found", admins)}
        {accountPanel("Renter Accounts", "No renter accounts yet", renters)}
    </AdminPage>
  );
}
