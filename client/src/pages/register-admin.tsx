import { useState, useEffect } from "react";
import { useParams, useLocation } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { apiRequest } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import TickToContinue from "@/components/tick-to-continue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { Loader2 } from "lucide-react";
import { Notice, PageTitle, Panel } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { COMPANY } from "@shared/constants";

const schema = z.object({
  firstName: z.string().min(1, "First name is required"),
  lastName: z.string().min(1, "Last name is required"),
  password: z.string().min(8, "Password must be at least 8 characters"),
  confirmPassword: z.string().min(1, "Please confirm your password"),
  ageConfirmed: z.boolean().refine(v => v === true, { message: "You must confirm you are 18 or older" }),
}).refine(d => d.password === d.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
});

type Form = z.infer<typeof schema>;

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

// Form type: body lettering at a size that reads like a printed form.
const LABEL = "block text-[0.9375rem] font-bold leading-snug";
const TEXT_LINK = "font-bold text-primary underline underline-offset-[3px] hover:decoration-2";
const ERROR = "mt-1 text-[0.9375rem] font-bold text-destructive";

interface InviteInfo {
  email: string;
  firstName: string;
  lastName: string;
}

export default function RegisterAdmin() {
  const { inviteToken } = useParams();
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (user?.role === "admin") navigate("/admin");
  }, [user, navigate]);

  const { data: inviteInfo, isLoading, error } = useQuery<InviteInfo>({
    queryKey: ["/api/admin-invite", inviteToken],
    queryFn: async () => {
      const res = await fetch(`/api/admin-invite/${inviteToken}`);
      if (!res.ok) {
        const body = await res.json() as { message: string };
        throw new Error(body.message);
      }
      return res.json() as Promise<InviteInfo>;
    },
    enabled: !!inviteToken,
    retry: false,
  });

  const form = useForm<Form>({
    resolver: zodResolver(schema),
    defaultValues: { firstName: "", lastName: "", password: "", confirmPassword: "", ageConfirmed: false },
  });
  const ageConfirmed = form.watch("ageConfirmed");

  useEffect(() => {
    if (inviteInfo) {
      form.setValue("firstName", inviteInfo.firstName ?? "");
      form.setValue("lastName", inviteInfo.lastName ?? "");
    }
  }, [inviteInfo, form]);

  const activate = useMutation({
    mutationFn: (data: Form) =>
      apiRequest("POST", "/api/auth/admin-activate", {
        inviteToken,
        password: data.password,
        firstName: data.firstName,
        lastName: data.lastName,
        ageConfirmed: true,
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["/api/auth/me"] });
      setDone(true);
      setTimeout(() => navigate("/admin"), 1500);
    },
    onError: (err: Error) => {
      toast({ title: "Activation failed", description: serverMessage(err, "Please try again."), variant: "destructive" });
    },
  });

  if (isLoading) {
    return (
      <PageShell width="narrow">
        <Loader2 className="mx-auto mt-12 h-8 w-8 animate-spin text-primary" />
      </PageShell>
    );
  }

  if (error || !inviteInfo) {
    return (
      <PageShell width="narrow">
        <PageTitle title="Invalid Invite" />
        <Notice tone="danger" className="text-base">
          {error instanceof Error ? error.message : "This invite link is invalid or has expired."}
        </Notice>
        <p className="mt-4">
          Contact <a href={`mailto:${COMPANY.email}`} className={TEXT_LINK}>{COMPANY.email}</a> for a new link.
        </p>
      </PageShell>
    );
  }

  if (done) {
    return (
      <PageShell width="narrow">
        <PageTitle title="Admin Account Activated!" />
        <Notice tone="success" className="text-base">Redirecting to the admin portal…</Notice>
      </PageShell>
    );
  }

  return (
    <PageShell width="narrow">
      <PageTitle
        title="Admin Account Setup"
        lead="Welcome to the team. Set your password to activate your admin account."
      />

      <Panel>
        <Notice tone="info" title="Internal admin portal — Deluxe Logistics staff only" className="mb-5" />
        {/* Email (read-only) */}
        <div className="mb-4">
          <Label className={`mb-1.5 ${LABEL}`}>Account Email</Label>
          <Input value={inviteInfo.email} readOnly className="cursor-not-allowed bg-secondary md:text-base" />
        </div>

        <form onSubmit={form.handleSubmit(d => activate.mutate(d))} className="space-y-4">
          <div className="grid gap-4 min-[420px]:grid-cols-2">
            <div>
              <Label className={`mb-1.5 ${LABEL}`}>First Name</Label>
              <Input {...form.register("firstName")} placeholder="Jane" className="md:text-base" />
              {form.formState.errors.firstName && (
                <p className={ERROR}>{form.formState.errors.firstName.message}</p>
              )}
            </div>
            <div>
              <Label className={`mb-1.5 ${LABEL}`}>Last Name</Label>
              <Input {...form.register("lastName")} placeholder="Doe" className="md:text-base" />
              {form.formState.errors.lastName && (
                <p className={ERROR}>{form.formState.errors.lastName.message}</p>
              )}
            </div>
          </div>

          <div>
            <Label className={`mb-1.5 ${LABEL}`}>
              Password
            </Label>
            <Input
              {...form.register("password")}
              type="password"
              placeholder="Minimum 8 characters"
              className="md:text-base"
            />
            {form.formState.errors.password && (
              <p className={ERROR}>{form.formState.errors.password.message}</p>
            )}
          </div>

          <div>
            <Label className={`mb-1.5 ${LABEL}`}>
              Confirm Password
            </Label>
            <Input
              {...form.register("confirmPassword")}
              type="password"
              placeholder="Repeat password"
              className="md:text-base"
            />
            {form.formState.errors.confirmPassword && (
              <p className={ERROR}>{form.formState.errors.confirmPassword.message}</p>
            )}
          </div>

          {/* Age attestation */}
          <div>
            <div className="flex items-center">
              <Checkbox
                id="ageConfirmed"
                checked={ageConfirmed}
                onCheckedChange={v => form.setValue("ageConfirmed", v === true, { shouldValidate: true })}
                className="h-6 w-6"
              />
              <Label htmlFor="ageConfirmed" className="flex min-h-11 flex-1 cursor-pointer items-center pl-3 text-base font-semibold leading-snug">
                I confirm that I am 18 years of age or older
              </Label>
            </div>
            {form.formState.errors.ageConfirmed && (
              <p className={ERROR}>{form.formState.errors.ageConfirmed.message}</p>
            )}
          </div>

          <Button
            type="submit"
            size="lg"
            className="h-auto min-h-14 w-full whitespace-normal px-4 py-2 leading-[1.1]"
            disabled={activate.isPending || !ageConfirmed}
          >
            {activate.isPending ? (
              <><Loader2 className="w-4 h-4 animate-spin" /> Activating…</>
            ) : (
              "Activate Admin Account"
            )}
          </Button>
          <TickToContinue ticked={ageConfirmed} />
        </form>
      </Panel>
    </PageShell>
  );
}
