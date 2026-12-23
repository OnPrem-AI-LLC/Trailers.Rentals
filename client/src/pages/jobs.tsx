import { useState, useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { Notice, PageTitle, Panel } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import TickToContinue from "@/components/tick-to-continue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import type { JobListing } from "@shared/schema";
import { ChevronDown, Loader2 } from "lucide-react";

const US_STATES = [
  "AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME",
  "MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA",
  "RI","SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY","DC",
];

const REQUIREMENTS = [
  "Valid Class A CDL",
  "Clean MVR (Motor Vehicle Record)",
  "Minimum 2 years OTR experience",
  "No DUI/DWI convictions",
  "Ability to pass DOT physical",
  "Must be authorized to work in the US",
];

const BENEFITS = [
  "Competitive per-mile rates",
  "No-touch freight available",
  "Consistent home-time schedule",
  "Late-model equipment",
  "Fuel card & ELD provided",
  "Direct deposit weekly",
];

const TYPE_LABEL: Record<string, string> = {
  "full-time": "Full-time",
  "part-time": "Part-time",
  "contract": "Contract",
};

const formSchema = z.object({
  fullName: z.string().min(2, "Full name required"),
  email: z.string().email("Valid email required"),
  phone: z.string().min(7, "Phone required"),
  cdlNumber: z.string().min(1, "CDL number required"),
  cdlState: z.string().length(2, "Select state"),
  cdlClass: z.enum(["A", "B", "C"]),
  yearsExperience: z.coerce.number().int().min(0).max(60),
  desiredPosition: z.enum(["otr", "regional", "local"]).optional(),
  hasTwic: z.boolean().default(false),
  hasHazmat: z.boolean().default(false),
  hasTanker: z.boolean().default(false),
  references: z.string().max(1000).optional(),
  coverLetter: z.string().max(2000).optional(),
  ageConfirmed: z.boolean().refine((v) => v === true, { message: "You must confirm you are 18 or older" }),
});

// apiRequest throws "<status>: <body>"; pull the server's own message out of the JSON body.
function serverMessage(err: Error, fallback: string): string {
  try {
    const body = JSON.parse(err.message.replace(/^\d{3}:\s*/, "")) as {
      message?: string;
      errors?: { message?: string }[];
    };
    return body.errors?.[0]?.message || body.message || fallback;
  } catch {
    return err.message || fallback;
  }
}

type FormValues = z.infer<typeof formSchema>;

/** Lettered head over a heavy rule, then a dashed list. */
function Sheet({ title, items }: { title: string; items: readonly string[] }) {
  return (
    <div className="min-w-0">
      <h2 className="lettering border-b-[3px] border-maroon pb-1.5 text-[1.8125rem]">{title}</h2>
      <ul className="mt-1.5 text-[1.0625rem]">
        {items.map((line) => (
          <li key={line} className="flex gap-2.5 py-1.5 leading-snug">
            <span aria-hidden="true" className="mt-2.5 h-[3px] w-[18px] shrink-0 bg-rule" />
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function Jobs() {
  const { toast } = useToast();
  const [submitted, setSubmitted] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [selectedListing, setSelectedListing] = useState<JobListing | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

  const { data: listings = [], isLoading: listingsLoading } = useQuery<JobListing[]>({
    queryKey: ["/api/jobs"],
  });

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      fullName: "",
      email: "",
      phone: "",
      cdlNumber: "",
      cdlState: "",
      cdlClass: "A",
      yearsExperience: 0,
      desiredPosition: undefined,
      hasTwic: false,
      hasHazmat: false,
      hasTanker: false,
      references: "",
      coverLetter: "",
      ageConfirmed: false,
    },
  });
  const ageConfirmed = form.watch("ageConfirmed");

  const submitMut = useMutation({
    mutationFn: (values: FormValues) =>
      apiRequest("POST", "/api/driver-applications", values),
    onSuccess: () => {
      setSubmitted(true);
    },
    onError: (err: Error) => {
      toast({
        title: "Submission failed",
        description: serverMessage(err, "Please try again."),
        variant: "destructive",
      });
    },
  });

  function onSubmit(values: FormValues) {
    submitMut.mutate({
      ...values,
      ...(selectedListing ? { jobListingId: String(selectedListing.id), jobListingTitle: selectedListing.title } : {}),
    } as FormValues);
  }

  function applyNow(listing?: JobListing) {
    setSelectedListing(listing ?? null);
    setFormOpen(true);
    setTimeout(() => {
      formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);
  }

  return (
    <PageShell>
      <PageTitle
        className="mb-4"
        kicker="Now Hiring"
        title="Drive for Deluxe."
        lead="We're looking for professional Class A CDL drivers who take pride in their work. Good equipment, fair pay, and a company that treats you like a professional."
      />
      <ul className="lettering flex flex-wrap gap-x-8 gap-y-2 text-[1.375rem] !leading-[1.1] text-heading">
        <li>Inwood / Martinsburg, WV area</li>
        <li>OTR & Regional routes</li>
        <li>Full-time positions</li>
      </ul>

      {/* Dynamic job listings */}
      {(listingsLoading || listings.length > 0) && (
        <section className="mt-9">
          <h2 className="border-b-[3px] border-maroon pb-2 text-[clamp(1.375rem,3vw,1.75rem)] leading-[1.15]">Open Positions</h2>
          <p className="mb-5 mt-3 text-[1.0625rem]">
            Click a position to apply. Don't see what you're looking for?{" "}
            <button
              type="button"
              onClick={() => applyNow()}
              className="font-bold text-primary underline underline-offset-4 hover:decoration-2"
            >
              Submit a general application
            </button>
            .
          </p>

          {listingsLoading ? (
            <div className="grid gap-5 sm:grid-cols-2" aria-busy="true">
              {[...Array(2)].map((_, i) => (
                <Skeleton key={i} className="h-44 w-full" />
              ))}
            </div>
          ) : (
            <div className="grid gap-5 sm:grid-cols-2">
              {listings.map((listing) => (
                <Panel key={listing.id} className="flex flex-col">
                  <h3 className="break-words font-label text-[1.8125rem] font-normal leading-[1.05] tracking-[0.02em]">{listing.title}</h3>
                  <p className="mt-1 font-semibold">{listing.location} · {TYPE_LABEL[listing.type] ?? listing.type}</p>
                  <p className="mb-4 mt-2 line-clamp-3 flex-1 leading-relaxed">{listing.description}</p>
                  <Button onClick={() => applyNow(listing)} className="w-full">Apply Now</Button>
                </Panel>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Requirements + benefits */}
      <div className="mt-9 grid gap-x-12 gap-y-7 md:grid-cols-2">
        <Sheet title="Requirements" items={REQUIREMENTS} />
        <Sheet title="What We Offer" items={BENEFITS} />
      </div>

      {/* Application form */}
      <div ref={formRef} className="mt-10 scroll-mt-20">
        {submitted ? (
          <Panel className="text-center">
            <div role="status" className="py-6">
              <h2 className="text-[1.75rem] leading-tight">Application Submitted!</h2>
              <p className="mx-auto mt-2 max-w-lg text-[1.0625rem]">
                We've received your application and sent a confirmation to your email. We review every
                application and will be in touch within 2 business days if you're a strong fit.
              </p>
            </div>
          </Panel>
        ) : (
          <div className="border-2 border-maroon bg-card">
            {/* Collapsed CTA header */}
            <button
              type="button"
              onClick={() => setFormOpen((o) => !o)}
              aria-expanded={formOpen}
              className="band flex w-full items-center justify-between gap-4 p-5 text-left hover:text-gilt sm:px-7"
            >
              <div className="min-w-0">
                <h2 className="break-words text-[clamp(1.375rem,3vw,1.875rem)] leading-[1.15]">
                  {selectedListing ? `Apply: ${selectedListing.title}` : "Ready to Apply?"}
                </h2>
                <span className="mt-1 block text-[1.0625rem]">
                  {selectedListing
                    ? `${selectedListing.location} · ${TYPE_LABEL[selectedListing.type] ?? selectedListing.type}`
                    : "Fill out the form below — takes about 3 minutes."}
                </span>
              </div>
              <ChevronDown aria-hidden="true" className={`h-7 w-7 shrink-0 text-gilt ${formOpen ? "rotate-180" : ""}`} />
            </button>

            {formOpen && (
              <div className="px-4 pb-7 sm:px-7">
                {selectedListing && (
                  <Notice className="mt-6">
                    <span className="font-bold">Applying for:</span> {selectedListing.title} · {selectedListing.location}
                    <button
                      type="button"
                      onClick={() => setSelectedListing(null)}
                      className="flex min-h-11 items-center font-bold text-primary underline underline-offset-4 hover:decoration-2"
                    >
                      Switch to general application
                    </button>
                  </Notice>
                )}
                <Form {...form}>
                  <form onSubmit={form.handleSubmit(onSubmit)} className="mt-7 space-y-8">

                    {/* Personal Info */}
                    <div>
                      <h3 className="lettering mb-4 border-b border-maroon pb-1.5 text-2xl">Personal Information</h3>
                      <div className="grid sm:grid-cols-2 gap-4">
                        <FormField control={form.control} name="fullName" render={({ field }) => (
                          <FormItem>
                            <FormLabel>Full Name *</FormLabel>
                            <FormControl><Input placeholder="John Smith" {...field} /></FormControl>
                            <FormMessage />
                          </FormItem>
                        )} />
                        <FormField control={form.control} name="email" render={({ field }) => (
                          <FormItem>
                            <FormLabel>Email *</FormLabel>
                            <FormControl><Input type="email" placeholder="john@email.com" {...field} /></FormControl>
                            <FormMessage />
                          </FormItem>
                        )} />
                        <FormField control={form.control} name="phone" render={({ field }) => (
                          <FormItem>
                            <FormLabel>Phone *</FormLabel>
                            <FormControl><Input placeholder="(304) 555-0100" {...field} /></FormControl>
                            <FormMessage />
                          </FormItem>
                        )} />
                        <FormField control={form.control} name="desiredPosition" render={({ field }) => (
                          <FormItem>
                            <FormLabel>Desired Position</FormLabel>
                            <Select onValueChange={field.onChange} value={field.value ?? ""}>
                              <FormControl>
                                <SelectTrigger>
                                  <SelectValue placeholder="Select position" />
                                </SelectTrigger>
                              </FormControl>
                              <SelectContent>
                                <SelectItem value="otr">OTR (Over the Road)</SelectItem>
                                <SelectItem value="regional">Regional</SelectItem>
                                <SelectItem value="local">Local</SelectItem>
                              </SelectContent>
                            </Select>
                            <FormMessage />
                          </FormItem>
                        )} />
                      </div>
                    </div>

                    {/* CDL Info */}
                    <div>
                      <h3 className="lettering mb-4 border-b border-maroon pb-1.5 text-2xl">CDL Information</h3>
                      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <FormField control={form.control} name="cdlClass" render={({ field }) => (
                          <FormItem>
                            <FormLabel>CDL Class *</FormLabel>
                            <Select onValueChange={field.onChange} value={field.value}>
                              <FormControl>
                                <SelectTrigger>
                                  <SelectValue placeholder="Class" />
                                </SelectTrigger>
                              </FormControl>
                              <SelectContent>
                                <SelectItem value="A">Class A</SelectItem>
                                <SelectItem value="B">Class B</SelectItem>
                                <SelectItem value="C">Class C</SelectItem>
                              </SelectContent>
                            </Select>
                            <FormMessage />
                          </FormItem>
                        )} />
                        <FormField control={form.control} name="cdlState" render={({ field }) => (
                          <FormItem>
                            <FormLabel>Issuing State *</FormLabel>
                            <Select onValueChange={field.onChange} value={field.value}>
                              <FormControl>
                                <SelectTrigger>
                                  <SelectValue placeholder="State" />
                                </SelectTrigger>
                              </FormControl>
                              <SelectContent>
                                {US_STATES.map((s) => (
                                  <SelectItem key={s} value={s}>{s}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <FormMessage />
                          </FormItem>
                        )} />
                        <FormField control={form.control} name="cdlNumber" render={({ field }) => (
                          <FormItem>
                            <FormLabel>CDL Number *</FormLabel>
                            <FormControl><Input placeholder="123456789" {...field} /></FormControl>
                            <FormMessage />
                          </FormItem>
                        )} />
                        <FormField control={form.control} name="yearsExperience" render={({ field }) => (
                          <FormItem>
                            <FormLabel>Years Experience *</FormLabel>
                            <FormControl><Input type="number" min={0} max={60} {...field} /></FormControl>
                            <FormMessage />
                          </FormItem>
                        )} />
                      </div>
                    </div>

                    {/* Endorsements */}
                    <div>
                      <h3 className="lettering mb-4 border-b border-maroon pb-1.5 text-2xl">Endorsements &amp; Credentials</h3>
                      <div className="flex flex-wrap gap-x-7">
                        <FormField control={form.control} name="hasTwic" render={({ field }) => (
                          <FormItem className="flex min-h-11 items-center gap-2.5 space-y-0">
                            <FormControl>
                              <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                            </FormControl>
                            <FormLabel className="flex min-h-11 cursor-pointer items-center text-base">TWIC Card</FormLabel>
                          </FormItem>
                        )} />
                        <FormField control={form.control} name="hasHazmat" render={({ field }) => (
                          <FormItem className="flex min-h-11 items-center gap-2.5 space-y-0">
                            <FormControl>
                              <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                            </FormControl>
                            <FormLabel className="flex min-h-11 cursor-pointer items-center text-base">Hazmat Endorsement</FormLabel>
                          </FormItem>
                        )} />
                        <FormField control={form.control} name="hasTanker" render={({ field }) => (
                          <FormItem className="flex min-h-11 items-center gap-2.5 space-y-0">
                            <FormControl>
                              <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                            </FormControl>
                            <FormLabel className="flex min-h-11 cursor-pointer items-center text-base">Tanker Endorsement</FormLabel>
                          </FormItem>
                        )} />
                      </div>
                    </div>

                    {/* References + Cover Letter */}
                    <div className="grid sm:grid-cols-2 gap-4">
                      <FormField control={form.control} name="references" render={({ field }) => (
                        <FormItem>
                          <FormLabel>References</FormLabel>
                          <FormControl>
                            <Textarea
                              placeholder="Name, company, phone — one per line"
                              className="min-h-[120px] resize-none"
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )} />
                      <FormField control={form.control} name="coverLetter" render={({ field }) => (
                        <FormItem>
                          <FormLabel>Brief Introduction</FormLabel>
                          <FormControl>
                            <Textarea
                              placeholder="Tell us a bit about yourself and why you want to drive for Deluxe..."
                              className="min-h-[120px] resize-none"
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )} />
                    </div>

                    {/* Age attestation */}
                    <FormField control={form.control} name="ageConfirmed" render={({ field }) => (
                      <FormItem>
                        <div className="flex min-h-11 items-center gap-2.5">
                          <FormControl>
                            <Checkbox checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} />
                          </FormControl>
                          <FormLabel className="flex min-h-11 cursor-pointer items-center text-base leading-snug">
                            I confirm that I am 18 years of age or older
                          </FormLabel>
                        </div>
                        <FormMessage />
                      </FormItem>
                    )} />

                    <Button
                      type="submit"
                      size="lg"
                      disabled={submitMut.isPending || !ageConfirmed}
                      className="w-full sm:w-auto"
                    >
                      {submitMut.isPending ? (
                        <><Loader2 className="animate-spin" /> Submitting…</>
                      ) : (
                        "Submit Application"
                      )}
                    </Button>
                    <TickToContinue ticked={ageConfirmed} />
                    <p className="text-[0.9375rem] text-muted-foreground">
                      We'll respond within 2 business days. No spam, ever.
                    </p>
                  </form>
                </Form>
              </div>
            )}
          </div>
        )}
      </div>
    </PageShell>
  );
}
