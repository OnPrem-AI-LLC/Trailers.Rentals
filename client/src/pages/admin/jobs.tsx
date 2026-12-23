import { useState } from "react";
import { useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { useLocation, Link } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AdminPage, EmptyState, RULED } from "@/components/admin/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Skeleton } from "@/components/ui/skeleton";
import { Plus, Pencil, Trash2, Loader2, ToggleLeft, ToggleRight } from "lucide-react";
import type { JobListing } from "@shared/schema";

const formSchema = z.object({
  title: z.string().min(1, "Title required"),
  location: z.string().min(1, "Location required"),
  description: z.string().min(1, "Description required"),
  type: z.enum(["full-time", "part-time", "contract"]),
  status: z.enum(["active", "inactive"]),
  displayOrder: z.coerce.number().int().min(0).default(0),
});

type FormValues = z.infer<typeof formSchema>;

const TYPE_LABEL: Record<string, string> = {
  "full-time": "Full-time",
  "part-time": "Part-time",
  "contract": "Contract",
};

function JobForm({
  initialValues,
  onSave,
  onCancel,
  isPending,
}: {
  initialValues?: Partial<FormValues>;
  onSave: (values: FormValues) => void;
  onCancel: () => void;
  isPending: boolean;
}) {
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      title: "",
      location: "Inwood, WV",
      description: "",
      type: "full-time",
      status: "active",
      displayOrder: 0,
      ...initialValues,
    },
  });

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSave)} className="space-y-4">
        <div className="grid sm:grid-cols-2 gap-4">
          <FormField control={form.control} name="title" render={({ field }) => (
            <FormItem>
              <FormLabel>Job Title *</FormLabel>
              <FormControl><Input placeholder="e.g. Class A CDL Driver — OTR" {...field} /></FormControl>
              <FormMessage />
            </FormItem>
          )} />
          <FormField control={form.control} name="location" render={({ field }) => (
            <FormItem>
              <FormLabel>Location *</FormLabel>
              <FormControl><Input placeholder="e.g. Inwood, WV" {...field} /></FormControl>
              <FormMessage />
            </FormItem>
          )} />
        </div>

        <div className="grid sm:grid-cols-3 gap-4">
          <FormField control={form.control} name="type" render={({ field }) => (
            <FormItem>
              <FormLabel>Position Type</FormLabel>
              <Select onValueChange={field.onChange} value={field.value}>
                <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                <SelectContent>
                  <SelectItem value="full-time">Full-time</SelectItem>
                  <SelectItem value="part-time">Part-time</SelectItem>
                  <SelectItem value="contract">Contract</SelectItem>
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )} />
          <FormField control={form.control} name="status" render={({ field }) => (
            <FormItem>
              <FormLabel>Status</FormLabel>
              <Select onValueChange={field.onChange} value={field.value}>
                <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )} />
          <FormField control={form.control} name="displayOrder" render={({ field }) => (
            <FormItem>
              <FormLabel>Display Order</FormLabel>
              <FormControl><Input type="number" min={0} {...field} /></FormControl>
              <FormMessage />
            </FormItem>
          )} />
        </div>

        <FormField control={form.control} name="description" render={({ field }) => (
          <FormItem>
            <FormLabel>Description *</FormLabel>
            <FormControl>
              <Textarea
                placeholder="Describe the position, responsibilities, pay structure, home time, etc."
                className="min-h-[140px] resize-none"
                {...field}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )} />

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
          <Button type="submit" disabled={isPending}>
            {isPending ? <><Loader2 className="animate-spin" />Saving…</> : "Save Listing"}
          </Button>
        </DialogFooter>
      </form>
    </Form>
  );
}

export default function AdminJobsPage() {
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<JobListing | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  useEffect(() => {
    if (!authLoading && (!user || user.role !== "admin")) navigate(loginPath());
  }, [authLoading, user, navigate]);

  const { data: listings = [], isLoading } = useQuery<JobListing[]>({
    queryKey: ["/api/admin/jobs"],
    enabled: !!user && user.role === "admin",
  });

  const createMut = useMutation({
    mutationFn: (data: FormValues) => apiRequest("POST", "/api/admin/jobs", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/jobs"] });
      setDialogOpen(false);
      toast({ title: "Job listing created" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<FormValues> }) =>
      apiRequest("PATCH", `/api/admin/jobs/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/jobs"] });
      setDialogOpen(false);
      setEditing(null);
      toast({ title: "Job listing updated" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/admin/jobs/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/jobs"] });
      setDeleteConfirm(null);
      toast({ title: "Listing deleted" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  function openNew() {
    setEditing(null);
    setDialogOpen(true);
  }

  function openEdit(listing: JobListing) {
    setEditing(listing);
    setDialogOpen(true);
  }

  function handleSave(values: FormValues) {
    if (editing) {
      updateMut.mutate({ id: editing.id, data: values });
    } else {
      createMut.mutate(values);
    }
  }

  function toggleStatus(listing: JobListing) {
    const newStatus = listing.status === "active" ? "inactive" : "active";
    updateMut.mutate({ id: listing.id, data: { status: newStatus } });
  }

  if (authLoading || !user) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }
  if (user.role !== "admin") return null;

  const isPending = createMut.isPending || updateMut.isPending;

  return (
    <AdminPage
      title="Job Listings"
      lead="Manage open driving positions shown on the Jobs page"
      width="medium"
      footer={false}
      actions={<Button onClick={openNew}><Plus /> Add Listing</Button>}
    >
      {isLoading ? (
        <div className="space-y-2">
          {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-20 w-full" />)}
        </div>
      ) : listings.length === 0 ? (
        <EmptyState title="No job listings yet">
          <p>Create your first listing to start attracting drivers.</p>
          <Button onClick={openNew} variant="outline" className="mt-4"><Plus /> Create First Listing</Button>
        </EmptyState>
      ) : (
        <div className={RULED}>
          {listings.map((listing) => {
            const active = listing.status === "active";
            return (
              <div key={listing.id} className={`flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 ${active ? "" : "bg-secondary"}`}>
                <div className="min-w-0 flex-1 basis-64">
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <span className="font-bold">{listing.title}</span>
                    <Badge variant={active ? "success" : "secondary"}>{active ? "Active" : "Inactive"}</Badge>
                    <Badge variant="outline">{TYPE_LABEL[listing.type] ?? listing.type}</Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">{listing.location}</p>
                  <p className="mt-1 line-clamp-2 text-sm">{listing.description}</p>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="[&_svg]:size-6"
                    onClick={() => toggleStatus(listing)}
                    title={active ? "Deactivate" : "Activate"}
                    aria-label={active ? "Deactivate" : "Activate"}
                  >
                    {active ? <ToggleRight className="text-success" /> : <ToggleLeft />}
                  </Button>
                  <Button variant="ghost" size="icon" title="Edit" aria-label="Edit listing" onClick={() => openEdit(listing)}>
                    <Pencil />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-destructive hover:text-destructive"
                    title="Delete"
                    aria-label="Delete listing"
                    onClick={() => setDeleteConfirm(listing.id)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={(open) => { if (!open) { setDialogOpen(false); setEditing(null); } }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Job Listing" : "New Job Listing"}</DialogTitle>
          </DialogHeader>
          <JobForm
            initialValues={editing ? {
              title: editing.title,
              location: editing.location,
              description: editing.description,
              type: editing.type as "full-time" | "part-time" | "contract",
              status: editing.status as "active" | "inactive",
              displayOrder: editing.displayOrder,
            } : undefined}
            onSave={handleSave}
            onCancel={() => { setDialogOpen(false); setEditing(null); }}
            isPending={isPending}
          />
        </DialogContent>
      </Dialog>

      {/* Delete Confirm Dialog */}
      <Dialog open={!!deleteConfirm} onOpenChange={(open) => { if (!open) setDeleteConfirm(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Job Listing?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This will permanently remove this listing from the jobs page. This cannot be undone.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteConfirm(null)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={deleteMut.isPending}
              onClick={() => deleteConfirm && deleteMut.mutate(deleteConfirm)}
            >
              {deleteMut.isPending ? <><Loader2 className="animate-spin" />Deleting…</> : "Delete Listing"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AdminPage>
  );
}
