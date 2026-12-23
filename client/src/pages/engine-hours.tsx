import { useParams, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Form, FormControl, FormField, FormItem, FormLabel, FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import { ChevronLeft } from "lucide-react";
import UnitHeading from "@/components/unit-heading";
import { Notice, PageTitle, Panel, SectionHeading } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import type { EngineHourEntry, Rental } from "@shared/schema";
import { hasEngineHours } from "@shared/trailer-format";

interface TrailerInfo { name: string; vin: string; type: string; engineHourRate: number | null; }
interface RentalWithTrailer { rental: Rental; trailer: TrailerInfo | null; }

const submitSchema = z.object({
  currentReading: z.number({ invalid_type_error: "Enter a number" }).int().min(0, "Must be 0 or greater"),
  notes: z.string().max(500).optional(),
});
type SubmitForm = z.infer<typeof submitSchema>;

export default function EngineHoursPage() {
  const { rentalId } = useParams<{ rentalId: string }>();
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data, isLoading: rentalLoading } = useQuery<RentalWithTrailer>({
    queryKey: ["/api/rentals", rentalId, "info"],
    queryFn: async () => {
      const res = await fetch(`/api/rentals/${rentalId}/info`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load rental");
      return res.json() as Promise<RentalWithTrailer>;
    },
    enabled: !!user && !!rentalId,
  });

  const { data: entries = [], isLoading: entriesLoading } = useQuery<EngineHourEntry[]>({
    queryKey: ["/api/rentals", rentalId, "engine-hours"],
    queryFn: async () => {
      const res = await fetch(`/api/rentals/${rentalId}/engine-hours`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load engine hours");
      return res.json();
    },
    enabled: !!user && !!rentalId,
  });

  const latest = entries[0];

  const form = useForm<SubmitForm>({
    resolver: zodResolver(submitSchema),
    defaultValues: { currentReading: undefined as unknown as number, notes: "" },
  });

  const submitMut = useMutation({
    mutationFn: async (values: SubmitForm) => {
      const res = await apiRequest("POST", `/api/rentals/${rentalId}/engine-hours`, values);
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/rentals", rentalId, "engine-hours"] });
      form.reset({ currentReading: undefined as unknown as number, notes: "" });
      toast({ title: "Reading submitted!", description: "Your engine hour reading has been logged." });
    },
    onError: (err: Error) => toast({ title: "Submission failed", description: serverMessage(err, "Please try again."), variant: "destructive" }),
  });

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Skeleton className="h-8 w-48" />
      </div>
    );
  }

  if (!user) { navigate(loginPath()); return null; }

  const { trailer } = data ?? {};
  const rate = trailer?.engineHourRate || null;

  if (trailer && !hasEngineHours(trailer)) {
    return (
      <PageShell width="narrow">
        <PageTitle title="No engine hours to log" />
        <p className="mb-6 text-[1.0625rem]">Your {trailer.name} has no reefer unit, so there is nothing to read.</p>
        <Button onClick={() => navigate("/dashboard")}>Back to Dashboard</Button>
      </PageShell>
    );
  }

  const watchedReading = form.watch("currentReading");
  const previewHoursUsed = (watchedReading != null && latest?.currentReading != null)
    ? Math.max(0, watchedReading - latest.currentReading)
    : null;
  const previewCharge = (previewHoursUsed != null && rate != null)
    ? previewHoursUsed * rate
    : null;

  return (
    <PageShell width="narrow">
      <Button variant="link" className="mb-2 px-0" onClick={() => navigate("/dashboard")}>
        <ChevronLeft /> Back to Dashboard
      </Button>

      <PageTitle title="Engine Hours" className="mb-5" />
      <div className="mb-6">
        {trailer ? (
          <UnitHeading as="h2" label={trailer.name}>
            <p className="mt-1">VIN {trailer.vin}</p>
          </UnitHeading>
        ) : <p>Loading…</p>}
      </div>

      {/* Rate info */}
      {!rentalLoading && rate == null && (
        <Notice tone="success" title="Engine hours are included in your rate" className="mb-6">
          Nothing here is billed. Readings help us schedule reefer oil changes and service.
        </Notice>
      )}
      {rate != null && (
        <Notice tone="warning" title="Engine hour billing active" className="mb-6">
          Your reefer engine hours are billed at <strong>${(rate / 100).toFixed(2)}/hr</strong> above the base monthly rate.
        </Notice>
      )}

      {/* Previous reading */}
      {(rentalLoading || entriesLoading) ? (
        <Skeleton className="mb-6 h-16 w-full" />
      ) : latest ? (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-y border-brass py-3">
          <div>
            <p className="lettering text-lg text-muted-foreground">Last Reading</p>
            <p className="font-display text-3xl">{latest.currentReading.toLocaleString()} <span className="font-label text-2xl text-heading">hrs</span></p>
            <p className="text-sm text-muted-foreground">{new Date(latest.createdAt).toLocaleDateString()}</p>
          </div>
          <Badge variant="secondary">
            {latest.entryType === "admin_manual" ? "Admin entered" : "You submitted"}
          </Badge>
        </div>
      ) : (
        <p className="mb-6 border-y border-brass py-3">No previous readings on file.</p>
      )}

      {/* Submission form */}
      <Panel title="Submit Current Reading" className="mb-10">
        <Form {...form}>
          <form onSubmit={form.handleSubmit((v) => submitMut.mutate(v))} className="space-y-4">
            <FormField
              control={form.control}
              name="currentReading"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Current Engine Hours</FormLabel>
                  <FormControl>
                    <Input
                      type="number"
                      min={0}
                      placeholder={latest ? `Enter value > ${latest.currentReading}` : "e.g. 12450"}
                      {...field}
                      onChange={(e) => field.onChange(e.target.value === "" ? undefined : parseInt(e.target.value, 10))}
                      className="text-lg md:text-lg"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Live charge preview */}
            {previewCharge != null && (
              <Notice tone="warning" title="Estimated Surcharge">
                <p>
                  {previewHoursUsed} hrs × ${(rate! / 100).toFixed(2)}/hr = <strong>${(previewCharge / 100).toFixed(2)}</strong>
                </p>
                <p className="mt-0.5 text-sm">Admin will issue an invoice once verified.</p>
              </Notice>
            )}

            <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Notes <span className="font-medium text-muted-foreground">(optional)</span></FormLabel>
                  <FormControl>
                    <Textarea placeholder="Any comments about the reading…" rows={2} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <Button type="submit" disabled={submitMut.isPending} variant="rent" size="lg" className="w-full">
              {submitMut.isPending ? "Submitting…" : "Submit Reading"}
            </Button>
          </form>
        </Form>
      </Panel>

      {/* History */}
      <SectionHeading title="Reading History" className="mb-3" />
      {entriesLoading ? (
        <div className="space-y-2">{[0,1,2].map((i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : entries.length === 0 ? (
        <p className="py-6 text-center">No readings yet.</p>
      ) : (
        <ul className="border-t border-maroon">
          {entries.map((e) => (
            <li key={e.id} className="flex items-start justify-between gap-3 border-b border-border py-3 text-[0.9375rem]">
              <div className="min-w-0">
                <p className="text-lg font-bold">{e.currentReading.toLocaleString()} hrs</p>
                {e.hoursUsed != null && (
                  <p>
                    {e.hoursUsed} hrs used
                    {e.calculatedCharge != null && (
                      <span className="ml-2 font-bold text-warning">
                        → ${(e.calculatedCharge / 100).toFixed(2)} surcharge
                      </span>
                    )}
                    {e.stripeInvoiceItemId && (
                      <span className="ml-2 font-bold text-success">✓ Billed</span>
                    )}
                  </p>
                )}
                {e.notes && <p className="mt-1 text-muted-foreground [overflow-wrap:anywhere]">"{e.notes}"</p>}
              </div>
              <div className="shrink-0 text-right">
                <Badge variant={e.entryType === "admin_manual" ? "info" : "secondary"} className="mb-1">
                  {e.entryType === "admin_manual" ? "Admin" : "You"}
                </Badge>
                <p className="text-sm text-muted-foreground">{new Date(e.createdAt).toLocaleDateString()}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </PageShell>
  );
}
