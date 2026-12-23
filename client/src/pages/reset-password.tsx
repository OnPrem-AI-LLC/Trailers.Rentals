import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useParams, useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Form, FormField, FormItem, FormLabel, FormControl, FormMessage } from "@/components/ui/form";
import { Notice, PageTitle, Panel } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

const schema = z.object({
  password: z.string().min(8, "Password must be at least 8 characters"),
  confirmPassword: z.string(),
}).refine((d) => d.password === d.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"],
});
type FormValues = z.infer<typeof schema>;

// Form type: body lettering at a size that reads like a printed form.
const LABEL = "block text-[0.9375rem] font-bold leading-snug";

export default function ResetPasswordPage() {
  const { token } = useParams<{ token: string }>();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [done, setDone] = useState(false);

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { password: "", confirmPassword: "" },
  });

  const mutation = useMutation({
    mutationFn: (data: FormValues) =>
      apiRequest("POST", "/api/auth/reset-password", { token, password: data.password }),
    onSuccess: () => {
      setDone(true);
      setTimeout(() => setLocation("/login"), 3000);
    },
    onError: async (err: unknown) => {
      const msg = err instanceof Error ? err.message : "Reset link is invalid or has expired.";
      toast({ title: "Error", description: msg, variant: "destructive" });
    },
  });

  return (
    <PageShell width="narrow">
      <PageTitle title="Set a new password" lead="Enter your new password below." />

      <Panel>
        {done ? (
          <Notice tone="success" title="Password updated!" className="text-base">
            Redirecting you to login…
          </Notice>
        ) : (
          <Form {...form}>
            <form onSubmit={form.handleSubmit((d) => mutation.mutate(d))} className="space-y-4">
              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className={LABEL}>New password</FormLabel>
                    <FormControl>
                      <Input {...field} type="password" placeholder="Min 8 characters" className="md:text-base" autoFocus />
                    </FormControl>
                    <FormMessage className="text-[0.9375rem] font-bold" />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="confirmPassword"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className={LABEL}>Confirm password</FormLabel>
                    <FormControl>
                      <Input {...field} type="password" placeholder="Repeat your new password" className="md:text-base" />
                    </FormControl>
                    <FormMessage className="text-[0.9375rem] font-bold" />
                  </FormItem>
                )}
              />
              <Button type="submit" size="lg" className="w-full px-4" disabled={mutation.isPending}>
                {mutation.isPending ? "Saving…" : "Update password"}
              </Button>
            </form>
          </Form>
        )}
      </Panel>
    </PageShell>
  );
}
