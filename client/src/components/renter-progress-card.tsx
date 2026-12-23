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
  const look = small
    ? { size: "sm" as const, variant: "outline" as const, className: "h-auto min-h-11 whitespace-normal py-1.5 text-center md:h-auto md:min-h-9" }
    : { size: "lg" as const, variant: "rent" as const, className: "h-auto min-h-14 w-full whitespace-normal px-5 py-3 text-center text-2xl leading-tight sm:w-auto sm:px-8 sm:text-[1.75rem] sm:leading-tight" };
  if (action.to === "submit-documents") {
    return <Button {...look} disabled={submitting} onClick={onSubmitDocuments}>{submitting ? "Submitting…" : action.label}</Button>;
  }
  // An anchor on this page or an email address is for the browser, a path for the router.
  const plain = /^(#|mailto:|tel:)/.test(action.to);
  return (
    <Button asChild {...look}>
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
    <section aria-label="Your next step" className="mb-8 border-4 border-maroon bg-card p-1">
      <div className="border border-maroon p-4 sm:p-6">
        {step !== null && (
          <>
            <h2 className="mb-4 text-2xl leading-tight sm:text-[1.75rem]">Step {step} of {RENTER_STEPS.length}: {RENTER_STEPS[step - 1]}</h2>
            <ol className="mb-4 flex gap-1.5 sm:gap-3">
              {RENTER_STEPS.map((name, i) => {
                const done = i + 1 < step;
                const current = i + 1 === step;
                return (
                  <li key={name} aria-current={current ? "step" : undefined} className="min-w-0 flex-1">
                    <div className={`h-3 border border-maroon ${done ? "bg-maroon" : current ? "bg-gold" : ""}`} />
                    <span className={`lettering mt-1.5 hidden items-center gap-1 text-lg sm:flex ${current ? "text-heading" : "text-muted-foreground"}`}>
                      {done && <Check className="h-4 w-4 shrink-0" aria-hidden />}
                      {name}
                      {done && <span className="sr-only">, done</span>}
                    </span>
                  </li>
                );
              })}
            </ol>
          </>
        )}
        <p className="text-[1.0625rem]">{text}</p>
        {action && (
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <NextActionButton action={action} {...actions} />
            {action.or && <NextActionButton action={action.or} {...actions} small />}
          </div>
        )}
        {outstanding.length > 0 && (
          <div className="mt-5 border-t border-brass pt-4">
            <p className="mb-2 flex items-center gap-2 font-bold">
              <AlertCircle className="h-5 w-5 text-warning" /> {action ? "Also needed" : "Still needed"}
            </p>
            <div className="flex flex-wrap gap-2">
              {outstanding.map((o) => <NextActionButton key={o.to} action={o} {...actions} small />)}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
