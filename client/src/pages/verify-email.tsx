import { useEffect } from "react";
import { useLocation, useParams } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice, PageTitle } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { apiRequest, serverMessage } from "@/lib/queryClient";

export default function VerifyEmailPage() {
  const { token } = useParams<{ token: string }>();
  const { user, isLoading } = useAuth();
  const [, navigate] = useLocation();
  const qc = useQueryClient();

  const { mutate, isSuccess, isError, error } = useMutation({
    mutationFn: () => apiRequest("POST", "/api/auth/verify-email", { token }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["/api/dashboard"] }),
  });

  // The account being confirmed must be the one signed in (see the server route).
  useEffect(() => {
    if (isLoading) return;
    if (!user) navigate(loginPath());
    else mutate();
  }, [user?.id, isLoading, navigate, mutate]);

  return (
    <PageShell width="narrow">
      <PageTitle title="Confirm your email" />
      <div className="space-y-4">
        {isSuccess ? (
          <Notice tone="success" className="text-base">
            Your email is confirmed. Your applications and rentals are on your dashboard.
          </Notice>
        ) : isError ? (
          <Notice tone="danger" className="text-base">
            {serverMessage(error, "This link could not be confirmed. Please try again.")}
          </Notice>
        ) : (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" /> Confirming…
          </p>
        )}
        {(isSuccess || isError) && <Button size="lg" onClick={() => navigate("/dashboard")}>Go to your dashboard</Button>}
      </div>
    </PageShell>
  );
}
