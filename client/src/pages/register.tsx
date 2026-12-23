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
import { docLabel, type Certificate } from "@shared/documents";

const registerSchema = z.object({
  firstName: z.string().min(1, "First name is required"),
  lastName: z.string().min(1, "Last name is required"),
  password: z.string().min(8, "Password must be at least 8 characters"),
  confirmPassword: z.string().min(1, "Please confirm your password"),
  driverLicenseNumber: z.string().min(1, "Driver's license number is required"),
  ageConfirmed: z.boolean().refine(v => v === true, { message: "You must confirm you are 18 or older" }),
}).refine(d => d.password === d.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
});

type RegisterForm = z.infer<typeof registerSchema>;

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
  companyName: string;
  /** Not on file yet. Empty when there is no approved application. */
  documentsNeeded: Certificate[];
}

export default function Register() {
  const { inviteToken } = useParams();
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (user?.role === "renter") navigate("/dashboard");
    else if (user?.role === "admin") navigate("/admin");
  }, [user, navigate]);

  const { data: inviteInfo, isLoading: inviteLoading, error: inviteError } = useQuery<InviteInfo>({
    queryKey: ["/api/invite", inviteToken],
    queryFn: async () => {
      const res = await fetch(`/api/invite/${inviteToken}`);
      if (!res.ok) {
        const body = await res.json() as { message: string };
        throw new Error(body.message);
      }
      return res.json() as Promise<InviteInfo>;
    },
    enabled: !!inviteToken,
    retry: false,
  });

  const form = useForm<RegisterForm>({
    resolver: zodResolver(registerSchema),
    defaultValues: { firstName: "", lastName: "", password: "", confirmPassword: "", driverLicenseNumber: "", ageConfirmed: false },
  });
  const ageConfirmed = form.watch("ageConfirmed");

  useEffect(() => {
    if (inviteInfo) {
      form.setValue("firstName", inviteInfo.firstName);
      form.setValue("lastName", inviteInfo.lastName);
    }
  }, [inviteInfo, form]);

  const registerMut = useMutation({
    mutationFn: (data: RegisterForm) =>
      apiRequest("POST", "/api/auth/register-invite", {
        inviteToken,
        password: data.password,
        firstName: data.firstName,
        lastName: data.lastName,
        driverLicenseNumber: data.driverLicenseNumber,
        ageConfirmed: true,
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["/api/auth/me"] });
      setDone(true);
      setTimeout(() => navigate("/dashboard"), 1500);
    },
    onError: (err: Error) => {
      toast({ title: "Registration failed", description: serverMessage(err, "Please try again."), variant: "destructive" });
    },
  });

  if (inviteLoading) {
    return (
      <PageShell width="narrow">
        <Loader2 className="mx-auto mt-12 h-8 w-8 animate-spin text-primary" />
      </PageShell>
    );
  }

  if (inviteError || !inviteInfo) {
    return (
      <PageShell width="narrow">
        <PageTitle title="Invalid Invite" />
        <Notice tone="danger" className="text-base">
          {inviteError instanceof Error ? inviteError.message : "This invite link is invalid or has expired."}
        </Notice>
        <p className="mt-4">
          Please contact <a href={`mailto:${COMPANY.email}`} className={TEXT_LINK}>{COMPANY.email}</a> for assistance.
        </p>
      </PageShell>
    );
  }

  if (done) {
    return (
      <PageShell width="narrow">
        <PageTitle title="Account Created!" />
        <Notice tone="success" className="text-base">Redirecting to your dashboard…</Notice>
      </PageShell>
    );
  }

  return (
    <PageShell width="narrow">
      <PageTitle
        title="Create Your Account"
        lead={<>Welcome, <strong>{inviteInfo.companyName}</strong>! Complete registration to access your renter portal.</>}
      />

      <Panel>
        {/* Email (read-only) */}
        <div className="mb-4">
          <Label className={`mb-1.5 ${LABEL}`}>Account Email</Label>
          <Input value={inviteInfo.email} readOnly className="cursor-not-allowed bg-secondary md:text-base" />
        </div>

        <form onSubmit={form.handleSubmit(d => registerMut.mutate(d))} className="space-y-4">
          {/* Name row */}
          <div className="grid gap-4 min-[420px]:grid-cols-2">
            <div>
              <Label className={`mb-1.5 ${LABEL}`}>First Name</Label>
              <Input
                {...form.register("firstName")}
                placeholder="John"
                className="md:text-base"
              />
              {form.formState.errors.firstName && (
                <p className={ERROR}>{form.formState.errors.firstName.message}</p>
              )}
            </div>
            <div>
              <Label className={`mb-1.5 ${LABEL}`}>Last Name</Label>
              <Input
                {...form.register("lastName")}
                placeholder="Smith"
                className="md:text-base"
              />
              {form.formState.errors.lastName && (
                <p className={ERROR}>{form.formState.errors.lastName.message}</p>
              )}
            </div>
          </div>

          {/* Password */}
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

          {/* Driver's License */}
          <div>
            <Label className={`mb-1.5 ${LABEL}`}>
              Driver's License Number
            </Label>
            <Input
              {...form.register("driverLicenseNumber")}
              placeholder="e.g. WV123456789"
              className="md:text-base"
            />
            {form.formState.errors.driverLicenseNumber && (
              <p className={ERROR}>{form.formState.errors.driverLicenseNumber.message}</p>
            )}
          </div>

          {/* Required docs note */}
          {!!inviteInfo?.documentsNeeded.length && (
            <Notice tone="info" title="Documents required after registration:">
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {inviteInfo.documentsNeeded.map((type) => (
                  <li key={type}>{docLabel(type)}{type === "coi" ? `, naming ${COMPANY.name} as additional insured` : ""}</li>
                ))}
              </ul>
              <p className="mt-2">You can upload {inviteInfo.documentsNeeded.length > 1 ? "these" : "it"} from your dashboard.</p>
            </Notice>
          )}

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
            disabled={registerMut.isPending || !ageConfirmed}
          >
            {registerMut.isPending ? (
              <><Loader2 className="w-4 h-4 animate-spin" /> Creating Account…</>
            ) : (
              "Create Account & Go to Dashboard"
            )}
          </Button>
          <TickToContinue ticked={ageConfirmed} />
        </form>
      </Panel>
    </PageShell>
  );
}
