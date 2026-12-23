import { Link } from "wouter";
import { AlertCircle, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RENTER_STEPS, type NextAction, type RenterProgress } from "@shared/renter-progress";

interface ActionProps {
  action: NextAction;
  /** "submit-documents" happens in place instead of leading somewhere. */
  onSubmitDocuments: () => void;
  submitting: boolean;
}

export function NextActionButton({ action, onSubmitDocuments, submitting, small }: ActionProps & { small?: boolean }) {
  const cls = small ? "" : "bg-primary hover:bg-primary/90 text-white font-bold";
  const size = small ? "sm" as const : undefined;
  const variant = small ? "outline" as const : undefined;
  if (action.to === "submit-documents") {
    return <Button size={size} variant={variant} className={cls} disabled={submitting} onClick={onSubmitDocuments}>{submitting ? "Submitting…" : action.label}</Button>;
  }
  // An anchor on this page or an email address is for the browser, a path for the router.
  const plain = /^(#|mailto:)/.test(action.to);
  return (
    <Button asChild size={size} variant={variant} className={`${cls} h-auto min-h-9 whitespace-normal text-center`}>
      {plain ? <a href={action.to}>{action.label}</a> : <Link href={action.to}>{action.label}</Link>}
    </Button>
  );
}

/** "Step 3 of 5", what is going on, and the one thing to do next. */
export default function RenterProgressCard({ progress, ...actions }: { progress: RenterProgress } & Omit<ActionProps, "action">) {
  const { step, text, action, outstanding } = progress;
  // Nothing to say about a rental that is simply running.
  if (step === null && !action && !outstanding.length) return null;
  return (
    <section aria-label="Your next step" className="bg-card border border-border rounded-xl p-5 mb-6">
      {step !== null && (
        <>
          <h2 className="font-bold mb-3">Step {step} of {RENTER_STEPS.length}: {RENTER_STEPS[step - 1]}</h2>
          <ol className="flex gap-1.5 sm:gap-3 mb-4">
            {RENTER_STEPS.map((name, i) => {
              const done = i + 1 < step;
              const current = i + 1 === step;
              return (
                <li key={name} aria-current={current ? "step" : undefined} className="flex-1 min-w-0">
                  <div className={`h-1.5 rounded-full ${done ? "bg-green-600" : current ? "bg-primary" : "bg-muted"}`} />
                  <span className={`mt-1.5 hidden sm:flex items-center gap-1 text-xs ${current ? "text-foreground font-semibold" : "text-muted-foreground"}`}>
                    {done && <Check className="w-3 h-3 text-green-400" aria-hidden />}
                    {name}
                    {done && <span className="sr-only">, done</span>}
                  </span>
                </li>
              );
            })}
          </ol>
        </>
      )}
      <p className="text-sm text-muted-foreground">{text}</p>
      {action && <div className="mt-4"><NextActionButton action={action} {...actions} /></div>}
      {outstanding.length > 0 && (
        <div className="mt-4 pt-4 border-t border-border">
          <p className="text-sm font-semibold flex items-center gap-2 mb-2">
            <AlertCircle className="w-4 h-4 text-yellow-400" /> {action ? "Also needed" : "Still needed"}
          </p>
          <div className="flex flex-wrap gap-2">
            {outstanding.map((o) => <NextActionButton key={o.to} action={o} {...actions} small />)}
          </div>
        </div>
      )}
    </section>
  );
}
