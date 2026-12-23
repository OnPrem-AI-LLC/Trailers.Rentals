import { useEffect, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { Link } from "wouter";
import { PageTitle, Panel, SectionLink } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { ArrowLeft } from "lucide-react";
import { afterLoginPath } from "@shared/login-redirect";

// Form type: body lettering at a size that reads like a printed form.
const LABEL = "block text-[0.9375rem] font-bold leading-snug";
const TEXT_LINK = "font-bold text-primary underline underline-offset-[3px] hover:decoration-2";

export default function Login() {
  const { login, user } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);

  // Parse optional redirect query param (e.g. ?redirect=/dashboard/engine-hours/123)
  const redirectTo = new URLSearchParams(useSearch()).get("redirect");

  // Runs once signed in, whether just now or before this page opened
  useEffect(() => {
    if (!user) return;
    const path = afterLoginPath(redirectTo, user.role);
    // A document link is served by the server, not by a page of this app
    if (path.startsWith("/api/files/")) window.location.replace(path);
    else navigate(path, { replace: true });
  }, [user, redirectTo, navigate]);

  if (user) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      await login(email, password);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "";
      toast({
        title: "Sign in failed",
        description: msg.includes("401") ? "Invalid email or password." : "Something went wrong.",
        variant: "destructive",
      });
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
        title="Sign in"
        lead="Access your rental account or admin portal"
      />

      <Panel>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="email" className={LABEL}>
              Email
            </Label>
            <Input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              className="md:text-base"
              required
              autoComplete="email"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="password" className={LABEL}>
              Password
            </Label>
            <Input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="md:text-base"
              required
              autoComplete="current-password"
            />
          </div>

          <Button
            type="submit"
            size="lg"
            className="h-auto min-h-14 w-full whitespace-normal px-4 py-2 leading-[1.1]"
            disabled={loading}
          >
            {loading ? "Signing in..." : "Sign In"}
          </Button>
        </form>
      </Panel>

      <div className="mt-4 space-y-1 text-center">
        <p>
          <a href="/forgot-password" className={`inline-flex min-h-11 items-center ${TEXT_LINK}`}>
            Forgot your password?
          </a>
        </p>
        <p>
          Don't have an account?{" "}
          <Link href="/signup" className={`inline-flex min-h-11 items-center ${TEXT_LINK}`}>
            Create one
          </Link>
        </p>
        <p>
          New here?{" "}
          <SectionLink href="/#trailers" className={TEXT_LINK}>
            Choose a trailer and apply
          </SectionLink>
          . You do not need an account to apply.
        </p>
      </div>
    </PageShell>
  );
}
