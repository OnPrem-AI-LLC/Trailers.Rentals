import { useEffect } from "react";
import { useLocation, useParams } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Confirm your email</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {isSuccess ? (
            <p className="flex items-start gap-2 text-sm">
              <CheckCircle2 className="w-5 h-5 text-green-500 flex-shrink-0" />
              Your email is confirmed. Your applications and rentals are on your dashboard.
            </p>
          ) : isError ? (
            <p className="flex items-start gap-2 text-sm">
              <AlertCircle className="w-5 h-5 text-destructive flex-shrink-0" />
              {serverMessage(error, "This link could not be confirmed. Please try again.")}
            </p>
          ) : (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" /> Confirming…
            </p>
          )}
          {(isSuccess || isError) && <Button onClick={() => navigate("/dashboard")}>Go to your dashboard</Button>}
        </CardContent>
      </Card>
    </div>
  );
}
