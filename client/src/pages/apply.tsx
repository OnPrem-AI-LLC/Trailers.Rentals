import { useState, useEffect } from "react";
import { useParams, useLocation, Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { BackLink, Notice, PageTitle, Panel, PinstripeRule, RateLine, SectionLink, UnitTag } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, postForm, serverMessage } from "@/lib/queryClient";
import TickToContinue from "@/components/tick-to-continue";
import type { Document, PublicTrailer } from "@shared/schema";
import { formatPrice, formatTrailerName } from "@/lib/trailer-utils";
import { useAuth } from "@/hooks/use-auth";
import type { Company } from "@shared/schema";
import { REFUND_RULE, RESERVE_RULE, SERVICE_PLAN, formatCents, monthlyTotalCents, servicePlanSummary } from "@shared/pricing";
import { DOC_ACCEPT, DOC_MAX_BYTES, docLabel, docList, hasMcNumber, missingDocs, requiredDocs, type Certificate } from "@shared/documents";
import { engineHoursIncluded, formatTrailerAlt, isRepresentativePhoto } from "@shared/trailer-format";
import { COMPANY } from "@shared/constants";
import { FIRST_PERIOD_RULE } from "@shared/renewal";
import FirstPaymentLines from "@/components/first-payment-lines";

// Form type: body lettering at a size that reads like a printed form.
const LABEL = "block text-[0.9375rem] font-bold leading-snug";
const FIELD = "md:text-base disabled:bg-secondary disabled:opacity-100";
const HELP = "text-[0.9375rem] text-muted-foreground";
const TEXT_LINK = "font-bold text-primary underline underline-offset-[3px] hover:decoration-2";

/** The trailer being rented and its price, as a double-bordered plate at the head of the form. */
function TrailerPlate({ trailer }: { trailer: PublicTrailer }) {
  const photo = trailer.photos.find((p) => p.isPrimary) || trailer.photos[0];
  const representative = isRepresentativePhoto(photo?.url);
  return (
    <div className="mb-6 border-4 border-maroon bg-card p-1">
      <div className="flex flex-col border border-maroon sm:flex-row">
        {photo && (
          <div className="relative border-b border-maroon sm:w-56 sm:shrink-0 sm:border-b-0 sm:border-r">
            <img
              src={photo.url}
              alt={formatTrailerAlt(trailer, representative ? "representative fleet photo" : undefined)}
              className="block h-44 w-full object-cover object-[50%_35%] sm:absolute sm:inset-0 sm:h-full"
            />
            {representative && (
              <span className="absolute bottom-0 right-0 bg-maroon px-2 py-1 text-xs font-semibold text-cream">
                Representative fleet photo
              </span>
            )}
          </div>
        )}
        <div className="min-w-0 flex-1 p-3 sm:p-4">
          <div className="flex items-start gap-3">
            <UnitTag unit={trailer.unitNumber} />
            <div className="min-w-0 flex-1">
              <p className="font-label text-[1.8125rem] leading-[1.05] tracking-[0.02em] text-heading">{formatTrailerName(trailer)}</p>
              <span className="badge-available mt-2">Available</span>
            </div>
          </div>
          <div className="mt-3 border-t border-brass pt-2">
            <p className="font-display text-[2.5rem] leading-[1.15]">
              {formatPrice(trailer.priceMonthly)}{" "}
              <span className="font-label text-[1.6875rem] leading-none tracking-[0.03em] text-heading">a month</span>
            </p>
            <p className="text-[0.9375rem] font-semibold">
              {engineHoursIncluded(trailer) ? "Reefer hours included · " : ""}No mileage fees
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

function AgeCheck({ id, checked, onChange }: { id: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} className="h-6 w-6" />
      <Label htmlFor={id} className="flex min-h-11 flex-1 cursor-pointer items-center pl-3 text-base font-semibold leading-snug">
        I confirm that I am 18 years of age or older
      </Label>
    </div>
  );
}

// The optional Service Plan, offered on both application paths. The choice is
// stored on the application and becomes a line on the rental when approved.
function ServicePlanOptIn({ id, trailerType, checked, onChange }: { id: string; trailerType: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="border-2 border-maroon bg-secondary p-4 sm:px-6">
      <div className="flex items-start">
        <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} className="mt-2.5 h-6 w-6" />
        <div className="min-w-0 flex-1 pl-3">
          <Label htmlFor={id} className="lettering flex min-h-11 cursor-pointer items-center text-2xl leading-[1.1] text-heading">
            <span>Add the {SERVICE_PLAN.name}: {formatCents(SERVICE_PLAN.monthlyCents)}/month</span>
          </Label>
          <p className="text-[0.9375rem]">
            {servicePlanSummary(trailerType)} Billed with your rent; the first month is due with your first payment.
          </p>
          <p className="mt-1.5 text-sm text-muted-foreground">{SERVICE_PLAN.scope}</p>
        </div>
      </div>
    </div>
  );
}

/** The first payment as a ruled rate card. */
function FirstPaymentNote({ trailer, servicePlan }: { trailer: PublicTrailer; servicePlan: boolean }) {
  const priced = { monthlyRate: trailer.priceMonthly, servicePlanMonthly: servicePlan ? SERVICE_PLAN.monthlyCents : 0 };
  return (
    <div className="border-4 border-maroon bg-card p-1">
      <div className="border border-maroon p-3 sm:p-5">
        <p className="text-[0.9375rem]">
          <strong className="lettering mb-1.5 block text-[1.625rem] leading-[1.1] text-heading">Your first payment</strong>{" "}
          Based on the listed rate. Nothing is charged when you apply. It is due after you are approved and sign the agreement.
        </p>
        <PinstripeRule className="my-3" />
        <FirstPaymentLines rental={priced} totalLabel="Total due before pickup" />
        <p className="mt-3 text-[0.9375rem]">
          {FIRST_PERIOD_RULE} It is {formatCents(monthlyTotalCents(priced))} a month. No mileage fees.
        </p>
        <p className="mt-3 text-[0.9375rem]">{RESERVE_RULE}</p>
        <p className="mt-3 text-[0.9375rem]">
          {REFUND_RULE}
        </p>
      </div>
    </div>
  );
}

type Certificates = Partial<Record<Certificate, File>>;

/** Optional: whatever is attached here does not have to be uploaded after approval. */
function CertificateUploads({ mcNumber, wanted, files, onChange }: { mcNumber: string | null; wanted: Certificate[]; files: Certificates; onChange: (type: Certificate, file: File | undefined) => void }) {
  const { toast } = useToast();
  if (!wanted.length) return <p className={HELP}>Already on file: {docList(requiredDocs({ mcNumber }))}.</p>;
  return (
    <div className="space-y-4">
      <p className={HELP}>
        We need {wanted.length > 1 ? "these" : "this"} before pickup. Attach {wanted.length > 1 ? "them" : "it"} now if you can, and there is one step less after you are approved. PDF or photo, up to 20MB each.
        You can also add {wanted.length > 1 ? "them" : "it"} later. The insurance certificate must name {COMPANY.name} as additional insured.
      </p>
      {wanted.map((type) => {
        const file = files[type];
        return (
          <div key={type} className="space-y-1.5">
            <Label htmlFor={`file-${type}`} className={LABEL}>{docLabel(type)} (optional)</Label>
            {file ? (
              <div className="flex items-center justify-between gap-3 border border-input bg-secondary py-0.5 pl-3 text-[0.9375rem] font-semibold">
                <span className="truncate">{file.name}</span>
                <Button type="button" variant="ghost" className="shrink-0" onClick={() => onChange(type, undefined)}>Remove</Button>
              </div>
            ) : (
              <Input
                id={`file-${type}`}
                type="file"
                accept={DOC_ACCEPT}
                className="h-auto min-h-11 cursor-pointer md:text-base file:mr-3 file:cursor-pointer file:text-base file:font-bold file:text-heading file:underline file:underline-offset-[3px]"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  if (chosen && chosen.size > DOC_MAX_BYTES) {
                    e.target.value = "";
                    toast({ title: "File too large", description: "The maximum is 20MB.", variant: "destructive" });
                    return;
                  }
                  onChange(type, chosen);
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

interface ApplicationForm {
  companyName: string;
  ownerName: string;
  authorizedUser: string;
  email: string;
  mcNumber: string;
  dotNumber: string;
  phone: string;
  intendedUse: string;
  intendedUseDetails: string;
}

// Free text on the server, so older applications keep what they chose.
const PRIMARY_USES: { value: string; reeferOnly?: boolean }[] = [
  { value: "Regional dry freight" },
  { value: "Produce / perishable hauling", reeferOnly: true },
  { value: "Refrigerated / cold chain", reeferOnly: true },
  { value: "Spot loads / brokered freight" },
  { value: "Retail distribution" },
  { value: "Construction / building materials" },
  { value: "Other" },
];

interface Submitted {
  email: string;
  documentsSaved: Certificate[];
  documentsFailed: Certificate[];
}

const EMPTY_FORM: ApplicationForm = {
  companyName: "",
  ownerName: "",
  authorizedUser: "",
  email: "",
  mcNumber: "",
  dotNumber: "",
  phone: "",
  intendedUse: "",
  intendedUseDetails: "",
};

export default function Apply() {
  const { trailerId } = useParams();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const { user } = useAuth();
  const [form, setForm] = useState<ApplicationForm>(EMPTY_FORM);
  const [submitted, setSubmitted] = useState<Submitted | null>(null);
  const [certificates, setCertificates] = useState<Certificates>({});
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [servicePlan, setServicePlan] = useState(false);

  // Fetch existing company for logged-in users who have one on file
  const { data: existingCompany, isLoading: companyLoading } = useQuery<Company>({
    queryKey: ["/api/my/company"],
    queryFn: async () => {
      const res = await fetch("/api/my/company");
      if (!res.ok) throw new Error("No company");
      return res.json();
    },
    enabled: !!user?.companyId,
    retry: false,
  });

  // Certificates the company already gave us are not asked for again
  const { data: documentsOnFile, isLoading: documentsLoading } = useQuery<Document[]>({
    queryKey: ["/api/documents"],
    enabled: !!existingCompany,
  });
  // For-hire carriers, the ones with an MC number, need the certificate of authority too.
  const mcNumber = existingCompany ? existingCompany.mcNumber : form.mcNumber;
  const wantedCertificates = missingDocs((documentsOnFile ?? []).map((d) => d.type), { mcNumber });
  const setCertificate = (type: Certificate, file: File | undefined) => setCertificates((prev) => ({ ...prev, [type]: file }));

  // Pre-fill form from logged-in user's account (fallback for users without a company)
  useEffect(() => {
    if (user && !existingCompany) {
      setForm((prev) => ({
        ...prev,
        email: user.email,
        ownerName: prev.ownerName || `${user.firstName} ${user.lastName}`.trim(),
      }));
    }
  }, [user, existingCompany]);

  const { data: trailer, isLoading, isError } = useQuery<PublicTrailer>({
    queryKey: ["/api/trailers", trailerId],
    queryFn: async () => {
      const res = await fetch(`/api/trailers/${trailerId}`);
      if (!res.ok) throw new Error("Trailer not found");
      return res.json() as Promise<PublicTrailer>;
    },
    enabled: !!trailerId,
  });

  const mutation = useMutation({
    mutationFn: async (data: ApplicationForm & { trailerId: string; ageConfirmed: true; servicePlan: boolean }) => {
      const attached = wantedCertificates.flatMap((type) => (certificates[type] ? [{ type, file: certificates[type] }] : []));
      let res: Response;
      if (attached.length) {
        const body = new FormData();
        body.append("payload", JSON.stringify(data));
        for (const { type, file } of attached) body.append(type, file);
        res = await postForm("/api/applications", body);
      } else {
        res = await apiRequest("POST", "/api/applications", data);
      }
      return { email: data.email, ...((await res.json()) as Omit<Submitted, "email">) };
    },
    onSuccess: ({ email, documentsSaved, documentsFailed }) => {
      setSubmitted({ email, documentsSaved, documentsFailed });
    },
    onError: (err: unknown) => {
      toast({ title: "Submission failed", description: serverMessage(err, "Something went wrong"), variant: "destructive" });
    },
  });

  const handleChange = (field: keyof ApplicationForm) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setForm((prev) => ({ ...prev, [field]: e.target.value }));
    };

  const [intendedUseError, setIntendedUseError] = useState<string | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trailerId) return;
    if (!form.intendedUse) {
      setIntendedUseError("Please select a primary use for the trailer.");
      return;
    }
    setIntendedUseError(null);
    if (!ageConfirmed) return;
    mutation.mutate({ ...form, trailerId, ageConfirmed: true, servicePlan });
  };

  if (isLoading || (user?.companyId && (companyLoading || documentsLoading))) {
    return (
      <PageShell width="medium" className="max-w-3xl space-y-4">
        <Skeleton className="h-10 w-1/2" />
        <Skeleton className="h-48 w-full" />
      </PageShell>
    );
  }

  if (isError || !trailer) {
    return (
      <PageShell width="medium" className="max-w-3xl">
        <PageTitle title="This unit isn't listed right now" lead="It may have been rented or taken in for service." />
        <Button asChild size="lg" className="max-w-full">
          <SectionLink href="/#trailers">See available trailers</SectionLink>
        </Button>
      </PageShell>
    );
  }

  if (trailer.status !== "available") {
    return (
      <PageShell width="medium" className="max-w-3xl">
        <PageTitle title="Trailer not available" lead="This trailer is currently unavailable." />
        <Button asChild size="lg" className="max-w-full">
          <Link href="/">See available trailers</Link>
        </Button>
      </PageShell>
    );
  }

  if (submitted) {
    return (
      <PageShell width="medium" className="max-w-3xl">
        <PageTitle title="Application submitted!" />
        <div className="space-y-4">
          <Notice tone="success" className="text-base">
            <p className="break-words">
              We've received your application for the{" "}
              <strong>{formatTrailerName(trailer)}</strong>.
              Our team will review it and contact you within 24 hours at{" "}
              <strong>{submitted.email}</strong>.
            </p>
            {submitted.documentsSaved.length > 0 && (
              <p className="mt-2">We also received your {docList(submitted.documentsSaved)}.</p>
            )}
          </Notice>
          {submitted.documentsFailed.length > 0 && (
            <Notice tone="warning" className="text-base">
              We could not save your {docList(submitted.documentsFailed)}. Please do not send the application again: you
              can upload {submitted.documentsFailed.length > 1 ? "them" : "it"} from your dashboard after you are approved.
            </Notice>
          )}
          <Button asChild size="lg">
            <Link href="/">Back to inventory</Link>
          </Button>
        </div>
      </PageShell>
    );
  }

  // Logged-in users with an existing company skip the form entirely
  if (existingCompany && trailer && !submitted) {
    const submitAsCompany = () => {
      if (!ageConfirmed) return;
      mutation.mutate({
        trailerId: trailerId!,
        ageConfirmed: true,
        servicePlan,
        companyName: existingCompany.name,
        ownerName: existingCompany.ownerName,
        authorizedUser: existingCompany.authorizedUser ?? "",
        email: existingCompany.email,
        mcNumber: existingCompany.mcNumber ?? "",
        dotNumber: existingCompany.dotNumber ?? "",
        phone: existingCompany.phone,
        intendedUse: "Returning customer",
        intendedUseDetails: "",
      });
    };

    return (
      <PageShell width="medium" className="max-w-3xl">
        <PageTitle
          kicker={<BackLink href={`/trailers/${trailerId}`}>Back to trailer</BackLink>}
          title="Confirm Rental Request"
          lead="Your company info is already on file. Confirm to submit."
        />
        <TrailerPlate trailer={trailer} />

        <div className="space-y-6">
          <Panel title="Company on file">
            <dl className="text-[0.9375rem] [&_dd]:[overflow-wrap:anywhere]">
              <RateLine label="Company">{existingCompany.name}</RateLine>
              <RateLine label="Owner">{existingCompany.ownerName}</RateLine>
              <RateLine label="Email">{existingCompany.email}</RateLine>
              <RateLine label="Phone">{existingCompany.phone}</RateLine>
              {existingCompany.dotNumber && <RateLine label="DOT">{existingCompany.dotNumber}</RateLine>}
              {existingCompany.mcNumber && <RateLine label="MC">{existingCompany.mcNumber}</RateLine>}
            </dl>
          </Panel>

          <Panel title={hasMcNumber(mcNumber) ? "Insurance and Authority" : "Insurance"}>
            <CertificateUploads mcNumber={mcNumber} wanted={wantedCertificates} files={certificates} onChange={setCertificate} />
          </Panel>
          <ServicePlanOptIn id="servicePlanCompany" trailerType={trailer.type} checked={servicePlan} onChange={setServicePlan} />
          <FirstPaymentNote trailer={trailer} servicePlan={servicePlan} />

          <Panel>
            <AgeCheck id="ageConfirmedCompany" checked={ageConfirmed} onChange={setAgeConfirmed} />
            <Button
              variant="rent"
              size="xl"
              className="mt-3 w-full"
              onClick={submitAsCompany}
              disabled={mutation.isPending || !ageConfirmed}
            >
              {mutation.isPending ? "Submitting..." : "Submit Rental Request"}
            </Button>
            <TickToContinue ticked={ageConfirmed} />
            <p className={`mt-3 text-center ${HELP}`}>
              Application typically reviewed within 24 hours
            </p>
          </Panel>
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell width="medium" className="max-w-3xl">
      <PageTitle
        kicker={<BackLink href={`/trailers/${trailerId}`}>Back to trailer</BackLink>}
        title="Rental Application"
        lead="Typically reviewed within 24 hours. We'll reach out to your email to confirm."
      />
      <TrailerPlate trailer={trailer} />

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Company */}
        <Panel title="Company Information">
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="companyName" className={LABEL}>Company Name *</Label>
                <Input
                  id="companyName"
                  value={form.companyName}
                  onChange={handleChange("companyName")}
                  placeholder="ABC Trucking LLC"
                  className={FIELD}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ownerName" className={LABEL}>Owner / Officer Name *</Label>
                <Input
                  id="ownerName"
                  value={form.ownerName}
                  onChange={handleChange("ownerName")}
                  placeholder="John Smith"
                  className={FIELD}
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="authorizedUser" className={LABEL}>Authorized User (if different from owner)</Label>
              <Input
                id="authorizedUser"
                value={form.authorizedUser}
                onChange={handleChange("authorizedUser")}
                placeholder="Driver/Manager name"
                className={FIELD}
              />
            </div>
          </div>
        </Panel>

        {/* Contact */}
        <Panel title="Contact Details">
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="email" className={LABEL}>Email Address *</Label>
                <Input
                  id="email"
                  type="email"
                  value={form.email}
                  onChange={handleChange("email")}
                  placeholder="john@abctrucking.com"
                  className={FIELD}
                  required
                  readOnly={!!user}
                  disabled={!!user}
                />
                {user && (
                  <p className={HELP}>
                    Linked to your account. <Link href="/login" className={TEXT_LINK}>Sign out</Link> to use a different email.
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="phone" className={LABEL}>Phone Number *</Label>
                <Input
                  id="phone"
                  type="tel"
                  value={form.phone}
                  onChange={handleChange("phone")}
                  placeholder="(555) 000-0000"
                  className={FIELD}
                  required
                />
              </div>
            </div>
          </div>
        </Panel>

        {/* DOT/MC */}
        <Panel title="Operating Authority">
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="dotNumber" className={LABEL}>DOT Number *</Label>
                <Input
                  id="dotNumber"
                  value={form.dotNumber}
                  onChange={handleChange("dotNumber")}
                  placeholder="1234567"
                  className={FIELD}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mcNumber" className={LABEL}>MC Number (if applicable)</Label>
                <Input
                  id="mcNumber"
                  value={form.mcNumber}
                  onChange={handleChange("mcNumber")}
                  placeholder="MC-000000"
                  className={FIELD}
                  aria-describedby="mcNumberHelp"
                />
                <p id="mcNumberHelp" className={HELP}>For-hire carriers. With an MC number we also need your certificate of authority{hasMcNumber(form.mcNumber) ? "; you can attach it below" : ""}.</p>
              </div>
            </div>
          </div>
        </Panel>

        {/* Intended Use */}
        <Panel title="Intended Use">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="intendedUse" className={LABEL}>Primary Use *</Label>
              <Select
                value={form.intendedUse}
                onValueChange={(val) => { setForm((prev) => ({ ...prev, intendedUse: val })); setIntendedUseError(null); }}
              >
                <SelectTrigger className={FIELD}>
                  <SelectValue placeholder="Select primary use..." />
                </SelectTrigger>
                <SelectContent>
                  {PRIMARY_USES.filter((u) => !u.reeferOnly || trailer.type === "reefer").map(({ value }) => (
                    <SelectItem key={value} value={value}>{value}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {intendedUseError && (
                <p className="text-[0.9375rem] font-bold text-destructive">{intendedUseError}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="intendedUseDetails" className={LABEL}>Additional Details</Label>
              <Textarea
                id="intendedUseDetails"
                value={form.intendedUseDetails}
                onChange={handleChange("intendedUseDetails")}
                placeholder="Lanes, typical freight type, estimated monthly usage, etc."
                className="resize-none font-medium md:text-base"
                rows={3}
              />
            </div>
          </div>
        </Panel>

        {/* Optional certificates */}
        <Panel title={hasMcNumber(mcNumber) ? "Insurance and Authority" : "Insurance"}>
          <div className="space-y-4">
            <CertificateUploads mcNumber={mcNumber} wanted={wantedCertificates} files={certificates} onChange={setCertificate} />
          </div>
        </Panel>

        <ServicePlanOptIn id="servicePlan" trailerType={trailer.type} checked={servicePlan} onChange={setServicePlan} />
        <FirstPaymentNote trailer={trailer} servicePlan={servicePlan} />

        <Panel>
          <AgeCheck id="ageConfirmed" checked={ageConfirmed} onChange={setAgeConfirmed} />
          <Button
            type="submit"
            variant="rent"
            size="xl"
            className="mt-3 w-full"
            disabled={mutation.isPending || !ageConfirmed}
          >
            {mutation.isPending ? "Submitting..." : "Submit Application"}
          </Button>
          <TickToContinue ticked={ageConfirmed} />
        </Panel>
      </form>
    </PageShell>
  );
}
