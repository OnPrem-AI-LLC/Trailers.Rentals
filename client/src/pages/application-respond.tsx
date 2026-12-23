import { useState } from "react";
import { useParams, Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Notice, PageTitle, Panel } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { ArrowLeft } from "lucide-react";
import type { RentalApplication } from "@shared/schema";
import { COMPANY } from "@shared/constants";

export default function ApplicationRespond() {
  const { renterToken } = useParams();
  const { toast } = useToast();
  const [response, setResponse] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const { data: app, isLoading, isError } = useQuery<Pick<RentalApplication, "id" | "companyName" | "ownerName" | "status">>({
    queryKey: ["/api/applications/respond", renterToken, "info"],
    queryFn: async () => {
      const res = await fetch(`/api/applications/respond/${renterToken}/info`);
      if (!res.ok) throw new Error("Application not found");
      return res.json();
    },
    enabled: !!renterToken,
  });

  const { data: questions } = useQuery<{ body: string; createdAt: string | Date }[]>({
    queryKey: ["/api/applications/respond", renterToken, "questions"],
    queryFn: async () => {
      const res = await fetch(`/api/applications/respond/${renterToken}/questions`);
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!renterToken && app?.status === "needs_info",
  });

  const mutation = useMutation({
    mutationFn: async (text: string) => {
      const res = await apiRequest("POST", `/api/applications/respond/${renterToken}`, { response: text });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ message: "Failed to submit" }));
        throw new Error((err as { message: string }).message);
      }
      return res.json();
    },
    onSuccess: () => {
      setSubmitted(true);
    },
    onError: (err: unknown) => {
      const message = err instanceof Error ? err.message : "Something went wrong";
      toast({ title: "Submission failed", description: message, variant: "destructive" });
    },
  });

  if (isLoading) {
    return (
      <PageShell width="medium" className="max-w-3xl space-y-4">
        <Skeleton className="h-10 w-1/2" />
        <Skeleton className="h-48 w-full" />
      </PageShell>
    );
  }

  if (isError || !app) {
    return (
      <PageShell width="medium" className="max-w-3xl">
        <PageTitle title="Application not found" />
        <Notice tone="danger" className="text-base">This link may have expired or is invalid.</Notice>
        <Button asChild variant="outline" className="mt-5">
          <Link href="/">Go to homepage</Link>
        </Button>
      </PageShell>
    );
  }

  if (app.status !== "needs_info") {
    return (
      <PageShell width="medium" className="max-w-3xl">
        <PageTitle title="Response not needed" />
        <Notice tone="info" className="text-base">
          Your application is currently under review. No additional information is needed at this time.
        </Notice>
        <Button asChild variant="outline" className="mt-5">
          <Link href="/">Back to homepage</Link>
        </Button>
      </PageShell>
    );
  }

  if (submitted) {
    return (
      <PageShell width="medium" className="max-w-3xl">
        <PageTitle title="Response submitted!" />
        <Notice tone="success" className="text-base">
          Our team will review your response and follow up with you within 24 hours.
        </Notice>
        <Button asChild size="lg" className="mt-5">
          <Link href="/">Back to homepage</Link>
        </Button>
      </PageShell>
    );
  }

  const latestQuestion = questions && questions.length > 0
    ? questions[0].body.replace(/^\[More Info Request\]\s*/, "")
    : null;

  return (
    <PageShell width="medium" className="max-w-3xl">
      <PageTitle
        kicker={
          <>
            <Link href="/" className="flex min-h-11 w-fit items-center gap-2 text-heading underline-offset-4 hover:underline">
              <ArrowLeft aria-hidden="true" className="h-5 w-5" />
              Back to homepage
            </Link>
            <span className="badge-rented mt-1">Follow-up Required</span>
          </>
        }
        title="Additional Information Needed"
        lead={<>Hello {app.ownerName} — our team has a few follow-up questions about your rental application for {app.companyName}.</>}
      />

      <div className="space-y-6">
        {latestQuestion && (
          <Panel title="Questions from our team">
            <p className="whitespace-pre-line break-words">{latestQuestion}</p>
          </Panel>
        )}

        <Panel title="Your Response">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="response" className="block text-[0.9375rem] font-bold leading-snug">Please answer the questions above *</Label>
              <Textarea
                id="response"
                value={response}
                onChange={(e) => setResponse(e.target.value)}
                placeholder="Type your response here..."
                className="resize-none font-medium md:text-base"
                rows={8}
                required
              />
            </div>

            <Button
              onClick={() => response.trim() && mutation.mutate(response.trim())}
              size="lg"
              className="w-full"
              disabled={!response.trim() || mutation.isPending}
            >
              {mutation.isPending ? "Submitting..." : "Submit Response"}
            </Button>

            <p className="text-center text-[0.9375rem] text-muted-foreground">
              Your response will be reviewed by our team within 24 hours.
              If you have an urgent question, email us at{" "}
              <a href={`mailto:${COMPANY.email}`} className="font-bold text-primary underline underline-offset-[3px] hover:decoration-2">
                {COMPANY.email}
              </a>.
            </p>
          </div>
        </Panel>
      </div>
    </PageShell>
  );
}
