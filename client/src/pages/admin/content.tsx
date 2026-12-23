import { useState, useEffect } from "react";
import { useLocation, Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { Panel } from "@/components/brand";
import { AdminPage, CAPTION, EmptyState, RULED } from "@/components/admin/kit";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Form, FormField, FormItem, FormLabel, FormControl, FormMessage } from "@/components/ui/form";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { Star, Plus, Trash2, Eye, EyeOff } from "lucide-react";
import type { Testimonial } from "@shared/schema";

const testimonialSchema = z.object({
  customerName: z.string().min(1, "Name required"),
  companyName: z.string().optional(),
  quote: z.string().min(10, "Quote too short"),
  rating: z.coerce.number().int().min(1).max(5).default(5),
  isActive: z.boolean().default(true),
  displayOrder: z.coerce.number().int().default(0),
});
type TestimonialForm = z.infer<typeof testimonialSchema>;

function StarRating({ rating = 5 }: { rating?: number | null }) {
  return (
    <div className="flex gap-0.5">
      {Array.from({ length: 5 }).map((_, i) => (
        <Star key={i} className={`h-4 w-4 text-brass ${i < (rating ?? 5) ? "fill-brass" : "fill-transparent"}`} />
      ))}
    </div>
  );
}

export default function AdminContentPage() {
  const [, navigate] = useLocation();
  const { user, isLoading: authLoading } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user || user.role !== "admin") navigate(loginPath());
  }, [user, authLoading, navigate]);

  const isAdmin = !!user && user.role === "admin";

  const { data: testimonials = [], isLoading } = useQuery<Testimonial[]>({
    queryKey: ["/api/admin/testimonials"],
    enabled: isAdmin,
  });

  const form = useForm<TestimonialForm>({
    resolver: zodResolver(testimonialSchema),
    defaultValues: { customerName: "", companyName: "", quote: "", rating: 5, isActive: true, displayOrder: 0 },
  });

  const createMut = useMutation({
    mutationFn: (data: TestimonialForm) => apiRequest("POST", "/api/admin/testimonials", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/testimonials"] });
      toast({ title: "Testimonial added" });
      form.reset();
      setShowForm(false);
    },
    onError: () => toast({ title: "Error adding testimonial", variant: "destructive" }),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<TestimonialForm> }) =>
      apiRequest("PATCH", `/api/admin/testimonials/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/testimonials"] });
      toast({ title: "Testimonial updated" });
      setEditingId(null);
    },
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/admin/testimonials/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/testimonials"] });
      toast({ title: "Testimonial removed" });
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
      title="Content Management"
      actions={
        <Button size="sm" onClick={() => { setShowForm(!showForm); setEditingId(null); }}>
          {!showForm && <Plus />} {showForm ? "Cancel" : "Add Testimonial"}
        </Button>
      }
    >
        {/* Add form */}
        {showForm && (
          <Panel title="New Testimonial" className="mb-6">
            <Form {...form}>
              <form onSubmit={form.handleSubmit((d) => createMut.mutate(d))} className="space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  <FormField control={form.control} name="customerName" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Customer Name</FormLabel>
                      <FormControl><Input placeholder="Mike T." {...field} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="companyName" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Company (optional)</FormLabel>
                      <FormControl><Input placeholder="MT Freight Solutions" {...field} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                </div>
                <FormField control={form.control} name="quote" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Quote</FormLabel>
                    <FormControl><Textarea placeholder="What did they say about Deluxe?" rows={3} {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                <div className="grid sm:grid-cols-3 gap-4">
                  <FormField control={form.control} name="rating" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Rating (1-5)</FormLabel>
                      <FormControl><Input type="number" min={1} max={5} {...field} /></FormControl>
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
                <div className="flex gap-2">
                  <Button type="submit" disabled={createMut.isPending} size="sm">
                    {createMut.isPending ? "Saving..." : "Add Testimonial"}
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => setShowForm(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            </Form>
          </Panel>
        )}

        {/* Testimonials List */}
        <h2 className="lettering mb-3 text-2xl">Testimonials ({testimonials.length})</h2>

        {isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full" />)}
          </div>
        ) : testimonials.length === 0 ? (
          <EmptyState title="No testimonials yet. Add one above." />
        ) : (
          <div className={RULED}>
            {testimonials.map((t) => (
              <div key={t.id} className="px-4 py-3">
                {editingId === t.id ? (
                  <QuickEditForm
                    testimonial={t}
                    onSave={(data) => updateMut.mutate({ id: t.id, data })}
                    onCancel={() => setEditingId(null)}
                    isPending={updateMut.isPending}
                  />
                ) : (
                  <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1 basis-64">
                      <div className="mb-1 flex flex-wrap items-center gap-2">
                        <span className="font-bold">{t.customerName}</span>
                        {t.companyName && <span className="text-sm text-muted-foreground">{t.companyName}</span>}
                        <StarRating rating={t.rating} />
                        <Badge variant={t.isActive ? "success" : "secondary"}>{t.isActive ? "Active" : "Hidden"}</Badge>
                      </div>
                      <p className="line-clamp-2 text-sm">&ldquo;{t.quote}&rdquo;</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="icon"
                        variant="ghost"
                        title={t.isActive ? "Hide" : "Show"}
                        aria-label={t.isActive ? "Hide" : "Show"}
                        onClick={() => updateMut.mutate({ id: t.id, data: { isActive: !t.isActive } })}
                        disabled={updateMut.isPending}
                      >
                        {t.isActive ? <EyeOff /> : <Eye />}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setEditingId(t.id)}>Edit</Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        title="Remove"
                        aria-label="Remove testimonial"
                        onClick={() => deleteMut.mutate(t.id)}
                        disabled={deleteMut.isPending}
                      >
                        <Trash2 />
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

function QuickEditForm({
  testimonial,
  onSave,
  onCancel,
  isPending,
}: {
  testimonial: Testimonial;
  onSave: (data: { customerName?: string; companyName?: string; quote?: string; rating?: number; displayOrder?: number }) => void;
  onCancel: () => void;
  isPending: boolean;
}) {
  const [name, setName] = useState(testimonial.customerName);
  const [company, setCompany] = useState(testimonial.companyName ?? "");
  const [quote, setQuote] = useState(testimonial.quote);
  const [rating, setRating] = useState(testimonial.rating ?? 5);
  const [order, setOrder] = useState(testimonial.displayOrder ?? 0);

  return (
    <div className="space-y-3">
      <div className="grid sm:grid-cols-2 gap-3">
        <div>
          <label className={`mb-1 block ${CAPTION}`}>Name</label>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className={`mb-1 block ${CAPTION}`}>Company</label>
          <Input value={company} onChange={(e) => setCompany(e.target.value)} />
        </div>
      </div>
      <div>
        <label className={`mb-1 block ${CAPTION}`}>Quote</label>
        <Textarea rows={2} value={quote} onChange={(e) => setQuote(e.target.value)} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={`mb-1 block ${CAPTION}`}>Rating</label>
          <Input type="number" min={1} max={5} value={rating} onChange={(e) => setRating(Number(e.target.value))} />
        </div>
        <div>
          <label className={`mb-1 block ${CAPTION}`}>Order</label>
          <Input type="number" value={order} onChange={(e) => setOrder(Number(e.target.value))} />
        </div>
      </div>
      <div className="flex gap-2">
        <Button size="sm" disabled={isPending}
          onClick={() => onSave({ customerName: name, companyName: company || undefined, quote, rating, displayOrder: order })}>
          Save
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
