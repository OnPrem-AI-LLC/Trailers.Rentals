import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Link } from "wouter";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Form, FormField, FormItem, FormLabel, FormControl, FormMessage } from "@/components/ui/form";
import { Notice, PageTitle, Panel } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

const schema = z.object({
  email: z.string().email("Valid email required"),
});
type FormValues = z.infer<typeof schema>;

// Form type: body lettering at a size that reads like a printed form.
const LABEL = "block text-[0.9375rem] font-bold leading-snug";
const TEXT_LINK = "font-bold text-primary underline underline-offset-[3px] hover:decoration-2";

export default function ForgotPasswordPage() {
  const { toast } = useToast();
  const [sent, setSent] = useState(false);

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: "" },
  });

  const mutation = useMutation({
    mutationFn: (data: FormValues) =>
      apiRequest("POST", "/api/auth/forgot-password", data),
    onSuccess: () => setSent(true),
    onError: () => {
      toast({ title: "Error", description: "Something went wrong. Please try again.", variant: "destructive" });
    },
  });

  return (
    <PageShell width="narrow">
      <PageTitle title="Reset your password" lead="Enter your email address and we'll send you a link to reset your password." />

      <Panel>
        {sent ? (
          <div className="space-y-4">
            <Notice tone="success" title="Check your email" className="text-base">
              If that email is registered, you'll receive a password reset link shortly.
            </Notice>
            <Button asChild variant="outline" className="w-full">
              <Link href="/login">Back to login</Link>
            </Button>
          </div>
        ) : (
          <Form {...form}>
            <form onSubmit={form.handleSubmit((d) => mutation.mutate(d))} className="space-y-4">
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className={LABEL}>Email address</FormLabel>
                    <FormControl>
                      <Input {...field} type="email" placeholder="you@company.com" className="md:text-base" autoFocus />
                    </FormControl>
                    <FormMessage className="text-[0.9375rem] font-bold" />
                  </FormItem>
                )}
              />
              <Button type="submit" size="lg" className="w-full px-4" disabled={mutation.isPending}>
                {mutation.isPending ? "Sending…" : "Send reset link"}
              </Button>
              <div className="text-center">
                <Link href="/login" className={`inline-flex min-h-11 items-center ${TEXT_LINK}`}>
                  Back to login
                </Link>
              </div>
            </form>
          </Form>
        )}
      </Panel>
    </PageShell>
  );
}
