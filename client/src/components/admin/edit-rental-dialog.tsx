import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import FirstPaymentLines from "@/components/first-payment-lines";
import { NATIVE_SELECT } from "@/components/admin/kit";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import type { Rental, Trailer } from "@shared/schema";
import { SERVICE_PLAN, formatCents, monthlyTotalCents } from "@shared/pricing";
import { hasPendingPrice, isClosed, isLive, neverPickedUp, raisesPrice, rateNeedsReason, termsEffect, termsToSign, trailerIsOut, type TermsEffect } from "@shared/rental-rules";
import { formatUnitLabel } from "@shared/trailer-format";

const pad = (n: number) => String(n).padStart(2, "0");

/** A stored time as the value of a date or datetime-local field, in the browser's own time zone. */
function toField(value: string | Date | null | undefined, withTime: boolean): string {
  if (!value) return "";
  const d = new Date(value);
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return withTime ? `${day}T${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
}

/** Noon for a date alone, so it is the same day in every US time zone. */
function fromField(value: string): string | null {
  if (!value) return null;
  return new Date(value.includes("T") ? value : `${value}T12:00`).toISOString();
}

const EFFECT_TEXT: Record<Exclude<TermsEffect, "refused">, string> = {
  save: "The agreement has not been sent yet, so the renter gets no email. It will show the new terms when you send it.",
  resend: "The renter already has the agreement. Saving sends them the new one to sign.",
  void: "The renter has signed but not paid. Saving voids that signature, closes their payment page and sends a new agreement to sign. The signed copy is kept under Documents.",
  amend: "This rental is active. It carries on, and the renter is emailed the changed agreement to sign.",
};

export default function EditRentalDialog({ rental, onClose }: { rental: Rental; onClose: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const closed = isClosed(rental);
  // The latest agreement's price, which may still wait for the renter's signature.
  const terms = termsToSign(rental);
  const hasPlan = terms.servicePlanMonthly > 0;

  const initial = {
    startDate: toField(rental.startDate, false),
    pickupDate: toField(rental.pickupDate, true),
    endDate: toField(rental.endDate, false),
  };
  const [trailerId, setTrailerId] = useState(rental.trailerId);
  const [rateText, setRateText] = useState((terms.monthlyRate / 100).toFixed(2));
  const [rateReason, setRateReason] = useState("");
  const [servicePlan, setServicePlan] = useState(hasPlan);
  const [dates, setDates] = useState(initial);
  const [note, setNote] = useState("");
  const [prorate, setProrate] = useState(false);

  const { data: trailers = [] } = useQuery<(Trailer & { heldBy: { id: string } | null })[]>({
    queryKey: ["/api/admin/trailers"],
    refetchOnMount: "always",
    enabled: !closed,
  });
  const options = trailers.filter((t) => t.id === rental.trailerId || (t.status === "available" && !t.heldBy));
  const trailer = trailers.find((t) => t.id === trailerId);
  const listPrice = trailer?.priceMonthly ?? null;

  const rate = Math.round(parseFloat(rateText) * 100);
  const rateValid = Number.isFinite(rate) && rate > 0;
  const rateChanged = rateValid && rate !== terms.monthlyRate;
  const trailerChanged = trailerId !== rental.trailerId;
  const planChanged = servicePlan !== hasPlan;
  const priceChanged = rateChanged || planChanged;
  const effect = priceChanged || trailerChanged ? termsEffect(rental) : null;
  const needsReason = rateValid && listPrice !== null && rateNeedsReason({ rate, listPrice, rateChanged, trailerChanged });
  const newPrice = { monthlyRate: rate, servicePlanMonthly: servicePlan ? (hasPlan ? terms.servicePlanMonthly : SERVICE_PLAN.monthlyCents) : 0 };
  const newTotal = monthlyTotalCents(newPrice);
  // The server's rule: a higher price is not billed until the renter signs it.
  const waits = effect === "amend" && priceChanged && raisesPrice(rental, newPrice);

  const changedDates = (Object.keys(initial) as (keyof typeof initial)[]).filter((k) => dates[k] !== initial[k]);
  const anything = !!effect || changedDates.length > 0 || !!note.trim();

  const save = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rental.id}/edit`, {
        agreementVersion: rental.agreementVersion,
        ...(trailerChanged ? { trailerId } : {}),
        ...(rateChanged ? { monthlyRate: rate } : {}),
        ...(needsReason ? { rateReason: rateReason.trim() } : {}),
        ...(planChanged ? { servicePlan } : {}),
        ...Object.fromEntries(changedDates.map((k) => [k, fromField(dates[k])])),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(priceChanged && prorate && !waits ? { prorate } : {}),
      });
      return res.json() as Promise<{ emailSent: boolean | null }>;
    },
    onSuccess: ({ emailSent }) => {
      for (const queryKey of [["/api/admin/rentals"], ["/api/admin/trailers"], ["/api/admin/email-logs"], ["/api/admin/notes"], ["/api/rentals", rental.id]]) {
        qc.invalidateQueries({ queryKey });
      }
      if (emailSent === false) {
        toast({ title: "Saved, but the email was not sent", description: "Use Resend Agreement on this page to try again.", variant: "destructive" });
      } else {
        toast({ title: "Rental saved", description: emailSent ? "The renter was emailed the agreement to sign." : undefined });
      }
      onClose();
    },
    onError: (err) => toast({ title: "Not saved", description: serverMessage(err, "The rental was not changed."), variant: "destructive" }),
  });

  const dateField = (key: keyof typeof initial, label: string, hint: string, opts: { withTime?: boolean; disabled?: boolean } = {}) => (
    <div>
      <Label htmlFor={`edit-${key}`}>{label}</Label>
      <Input
        id={`edit-${key}`}
        type={opts.withTime ? "datetime-local" : "date"}
        className="mt-1.5"
        disabled={opts.disabled}
        value={dates[key]}
        onChange={(e) => setDates((d) => ({ ...d, [key]: e.target.value }))}
      />
      <p className="text-[0.8125rem] text-muted-foreground mt-1">{hint}</p>
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Rental</DialogTitle>
          <DialogDescription>
            {closed ? "This rental is closed, so only notes can be added." : "Every change is recorded in the audit log with the old and new values."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {!closed && (
            <>
              <div>
                <Label htmlFor="edit-trailer">Trailer</Label>
                <select
                  id="edit-trailer"
                  className={`mt-1.5 ${NATIVE_SELECT}`}
                  value={trailerId}
                  onChange={(e) => setTrailerId(e.target.value)}
                >
                  {!options.length && <option value={rental.trailerId}>Loading…</option>}
                  {options.map((t) => (
                    <option key={t.id} value={t.id}>
                      {formatUnitLabel(t)}, VIN {t.vin}{t.id === rental.trailerId ? " (current)" : ""}
                    </option>
                  ))}
                </select>
                {trailerChanged && isLive(rental) && (
                  <p className="mt-1.5 text-[0.8125rem] font-semibold text-warning">
                    {trailerIsOut(rental)
                      ? "The renter has the current trailer. It goes to maintenance, and the new one needs a new pickup confirmation with photos. Log the last engine-hour reading of the current trailer first if you bill hours."
                      : "The current trailer becomes available again and the new one is marked rented."}
                  </p>
                )}
              </div>

              <div>
                <Label htmlFor="edit-rate">Monthly Rate ($)</Label>
                <Input id="edit-rate" type="number" step="0.01" min="0" className="mt-1.5" value={rateText} onChange={(e) => setRateText(e.target.value)} />
                {listPrice !== null && (
                  <p className="text-[0.8125rem] text-muted-foreground mt-1.5">
                    List price {formatCents(listPrice)}
                    {rate !== listPrice && (
                      <button type="button" className="ml-2 font-semibold text-primary underline underline-offset-2" onClick={() => setRateText((listPrice / 100).toFixed(2))}>Use list price</button>
                    )}
                  </p>
                )}
              </div>
              {needsReason && (
                <div>
                  <Label htmlFor="edit-rate-reason">Reason the rate is not the list price (required, logged)</Label>
                  <Input id="edit-rate-reason" className="mt-1.5" maxLength={500} value={rateReason} onChange={(e) => setRateReason(e.target.value)} />
                </div>
              )}

              <div className="flex items-start gap-2.5">
                <Checkbox id="edit-plan" checked={servicePlan} onCheckedChange={(v) => setServicePlan(v === true)} className="mt-0.5" />
                <Label htmlFor="edit-plan" className="text-sm font-normal leading-snug cursor-pointer">
                  {SERVICE_PLAN.name} ({formatCents(hasPlan ? terms.servicePlanMonthly : SERVICE_PLAN.monthlyCents)}/month, billed with rent)
                </Label>
              </div>

              {!rental.depositPaid && rateValid && (
                <div className="border border-input bg-background p-3">
                  <FirstPaymentLines rental={{ ...newPrice, reserveFeeAmount: rental.reserveFeeAmount }} totalLabel="First payment" />
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {dateField("startDate", "Start date",
                  rental.stripeSubscriptionId
                    ? "Fixed: monthly billing already runs from it."
                    : neverPickedUp(rental) && !rental.startDate ? "Set when the pickup is confirmed. The first monthly charge falls 30 days after it." : "The first monthly charge falls 30 days after it.",
                  { disabled: !!rental.stripeSubscriptionId || neverPickedUp(rental) })}
                {dateField("pickupDate", "Pickup",
                  rental.status === "pending_agreement" ? "The renter confirms or changes it when signing." : "Your local time.", { withTime: true })}
                {dateField("endDate", "Return date", "The renter is reminded 7 days and 1 day before. It does not stop billing; use Cancel Rental for that.")}
              </div>
            </>
          )}

          <div>
            <Label htmlFor="edit-note">Internal note</Label>
            <Textarea id="edit-note" rows={2} maxLength={2000} className="mt-1.5 text-sm" placeholder="Only admins see this" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>

          {effect && effect !== "refused" && (
            <div className="space-y-2 border border-l-8 border-warning bg-warning-soft p-3 text-sm" role="status">
              <p>{EFFECT_TEXT[effect]}</p>
              {effect === "amend" && priceChanged && rateValid && (
                <>
                  <p>
                    {waits
                      ? `Monthly billing stays at ${formatCents(monthlyTotalCents(rental))} until the renter signs, and changes to ${formatCents(newTotal)} with the first bill after that.`
                      : `Monthly billing changes to ${formatCents(newTotal)} from the next billing date.${hasPendingPrice(rental) ? " The higher price that was waiting for a signature is dropped." : ""}`}
                  </p>
                  {rental.stripeSubscriptionId && !waits && (
                    <div className="flex items-start gap-2">
                      <Checkbox id="edit-prorate" checked={prorate} onCheckedChange={(v) => setProrate(v === true)} />
                      <Label htmlFor="edit-prorate" className="text-sm font-normal leading-snug cursor-pointer">
                        Also charge or credit the difference for the rest of the current month, on the next bill
                      </Label>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !anything || (!closed && !rateValid) || (needsReason && rateReason.trim().length < 3)}>
            {save.isPending ? "Saving…" : effect === "void" ? "Void Signature and Save" : "Save Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
