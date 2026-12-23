import { useState } from "react";
import { useLocation, Link } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import { PageTitle, Panel } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { ArrowLeft } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";

// Form type: body lettering at a size that reads like a printed form.
const LABEL = "block text-[0.9375rem] font-bold leading-snug";
const TEXT_LINK = "font-bold text-primary underline underline-offset-[3px] hover:decoration-2";

export default function Signup() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    username: "",
    password: "",
    confirmPassword: "",
  });
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [loading, setLoading] = useState(false);

  if (user) {
    navigate(user.role === "admin" ? "/admin" : "/dashboard");
    return null;
  }

  const handleChange = (field: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((prev) => ({ ...prev, [field]: e.target.value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.password !== form.confirmPassword) {
      toast({ title: "Passwords don't match", variant: "destructive" });
      return;
    }
    if (!ageConfirmed) return;
    setLoading(true);
    try {
      const res = await apiRequest("POST", "/api/auth/signup", {
        firstName: form.firstName,
        lastName: form.lastName,
        username: form.username,
        password: form.password,
        ageConfirmed: true,
      });
      const data = await res.json();
      queryClient.setQueryData(["/api/auth/me"], data);
      navigate("/dashboard");
    } catch (err: unknown) {
      const message =
        err instanceof Error && /^4\d\d:/.test(err.message)
          ? serverMessage(err, "Please check the form and try again.")
          : "Something went wrong. Please try again.";
      toast({ title: "Sign up failed", description: message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <PageShell width="narrow">
      <PageTitle
        kicker={
          <Link href="/" className="inline-flex min-h-11 items-center gap-2 text-heading underline-offset-4 hover:underline">
            <ArrowLeft aria-hidden="true" className="h-5 w-5" />
            Back to site
          </Link>
        }
        title="Create account"
        lead="Follow your application and manage your rental. Use the email you applied with."
      />

      <Panel>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid gap-4 min-[420px]:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="firstName" className={LABEL}>First name</Label>
              <Input
                id="firstName"
                value={form.firstName}
                onChange={handleChange("firstName")}
                placeholder="Jane"
                className="md:text-base"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lastName" className={LABEL}>Last name</Label>
              <Input
                id="lastName"
                value={form.lastName}
                onChange={handleChange("lastName")}
                placeholder="Smith"
                className="md:text-base"
                required
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="email" className={LABEL}>Email</Label>
            <Input
              id="email"
              type="email"
              value={form.username}
              onChange={handleChange("username")}
              placeholder="you@company.com"
              className="md:text-base"
              required
              autoComplete="email"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="password" className={LABEL}>Password</Label>
            <Input
              id="password"
              type="password"
              value={form.password}
              onChange={handleChange("password")}
              placeholder="Min. 8 characters"
              className="md:text-base"
              required
              minLength={8}
              autoComplete="new-password"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="confirmPassword" className={LABEL}>Confirm password</Label>
            <Input
              id="confirmPassword"
              type="password"
              value={form.confirmPassword}
              onChange={handleChange("confirmPassword")}
              placeholder="Repeat password"
              className="md:text-base"
              required
              autoComplete="new-password"
            />
          </div>

          <div className="flex items-center">
            <Checkbox
              id="ageConfirmed"
              checked={ageConfirmed}
              onCheckedChange={(v) => setAgeConfirmed(v === true)}
              className="h-6 w-6"
            />
            <Label htmlFor="ageConfirmed" className="flex min-h-11 flex-1 cursor-pointer items-center pl-3 text-base font-semibold leading-snug">
              I confirm that I am 18 years of age or older
            </Label>
          </div>

          <Button
            type="submit"
            size="lg"
            className="h-auto min-h-14 w-full whitespace-normal px-4 py-2 leading-[1.1]"
            disabled={loading || !ageConfirmed}
          >
            {loading ? "Creating account..." : "Create Account"}
          </Button>
        </form>
      </Panel>

      <p className="mt-4 text-center">
        Already have an account?{" "}
        <Link href="/login" className={`inline-flex min-h-11 items-center ${TEXT_LINK}`}>
          Sign in
        </Link>
      </p>
    </PageShell>
  );
}
