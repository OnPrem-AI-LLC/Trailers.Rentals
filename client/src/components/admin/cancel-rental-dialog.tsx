import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import type { Rental } from "@shared/schema";
import { COMPANY } from "@shared/constants";
import { SERVICE_PLAN, formatCents } from "@shared/pricing";
import { refundDue, type RefundResult } from "@shared/refund-rules";
import { beforePickup, isLive, pickupUnrecorded, trailerIsOut } from "@shared/rental-rules";

type When = "now" | "period_end";

export default function CancelRentalDialog({ rental, returned, onClose }: {
  rental: Rental;
  /** Cents of the first payment that have gone back already. */
  returned: number;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [when, setWhen] = useState<When>("now");
  const [reason, setReason] = useState("");
  const [archive, setArchive] = useState(false);
  const [refundFee, setRefundFee] = useState(false);
  const early = beforePickup(rental);
  const canWait = isLive(rental) && !!rental.stripeSubscriptionId && !early;
  const total = refundDue(rental);
  const due = total != null ? Math.max(0, total - returned) : null;
  const allBack = early && rental.depositPaid && due === 0;
  const refund = early && rental.depositPaid && !allBack;
  const fee = early && rental.reserveFeeAmount ? formatCents(rental.reserveFeeAmount) : null;
  const out = trailerIsOut(rental);
  const unheard = rental.status === "pending_agreement" && !rental.agreementSentAt;

  const cancel = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rental.id}/cancel`, { when, reason: reason.trim(), ...(when === "now" ? { archive, refundReserveFee: !!fee && refundFee } : {}) });
      return res.json() as Promise<{ emailSent: boolean | null; endsAt?: string; refund?: RefundResult | null; reserveFeeRefund?: RefundResult | null }>;
    },
    onSuccess: ({ emailSent, endsAt, refund, reserveFeeRefund }) => {
      const refunds = [refund, reserveFeeRefund].filter((r): r is RefundResult => !!r);
      const byHand = refunds.some((r) => r.state === "by_hand");
      const sent = refunds.reduce((n, r) => n + (r.state === "sent" ? r.amount ?? 0 : 0), 0);
      for (const queryKey of [["/api/admin/rentals"], ["/api/admin/trailers"], ["/api/admin/email-logs"], ["/api/admin/queue"], ["/api/rentals", rental.id]]) qc.invalidateQueries({ queryKey });
      toast({
        title: endsAt
          ? `Rental ends ${new Date(endsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: COMPANY.timeZone })}`
          : "Rental cancelled",
        description: [
          sent > 0 && `${formatCents(sent)} refunded in Stripe.`,
          byHand && "A refund still has to be made. See the Payment section.",
          emailSent === false ? "The email to the renter could not be sent. Contact them yourself." : emailSent && "The renter was emailed.",
        ].filter(Boolean).join(" ") || undefined,
        variant: emailSent === false || byHand ? "destructive" : undefined,
      });
      onClose();
    },
    onError: (err) => {
      qc.invalidateQueries({ queryKey: ["/api/admin/rentals"] });
      toast({ title: "Not cancelled", description: serverMessage(err, "The rental was not changed."), variant: "destructive" });
    },
  });

  const effects = when === "now"
    ? [
        ...(rental.status === "pending_payment" ? ["The renter's payment page stops working."] : []),
        ...(rental.stripeSubscriptionId ? [early ? "Monthly billing stops at once." : "Monthly billing stops at once. The current month is not refunded."] : []),
        ...(isLive(rental) ? [out ? "The renter still has the trailer. It stays marked as rented until its return is confirmed." : "The trailer becomes available again."] : []),
        ...(refund ? [rental.stripeDepositIntentId
            ? `The trailer was not picked up, so ${due != null ? formatCents(due) : "the whole first payment"} is refunded to the renter's card now: ${returned > 0 ? `what is left of the first payment after ${formatCents(returned)} went back` : `first month's rent, deposit and any ${SERVICE_PLAN.name}`}. This cannot be undone.`
            : `The trailer was not picked up. The first payment was not made by card here, so refund ${due != null ? formatCents(due) : "it"} the way it was paid and record it on this page.`]
          : allBack ? ["The first payment has already gone back to the renter, so nothing more is refunded for it."]
          : rental.depositPaid ? [`The security deposit${rental.depositAmount != null ? ` of ${formatCents(rental.depositAmount)}` : ""} is flagged for you to refund in Stripe. Nothing is refunded automatically.`] : []),
        ...(pickupUnrecorded(rental) ? ["No pickup is on file. If the trailer never left the yard, close this and follow the note on the rental page first: the whole first payment is due back then."] : []),
        ...(fee ? [refundFee ? `The ${fee} reserve fee is refunded too.` : `The ${fee} reserve fee is kept.`] : []),
        unheard ? "The renter was never sent this agreement, so they get no email." : "The renter is emailed.",
      ]
    : [
        "The renter is not billed for another month and is emailed the end date.",
        out
          ? "The rental stays active until the trailer's return is confirmed."
          : "The rental is cancelled and the trailer is available again when the paid period ends.",
        "To undo this before then, remove the scheduled cancellation from the subscription in Stripe.",
      ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cancel Rental</DialogTitle>
          <DialogDescription>The payment and agreement records are kept.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          {canWait && (
            <RadioGroup value={when} onValueChange={(v) => setWhen(v as When)}>
              <div className="flex items-center gap-2">
                <RadioGroupItem value="now" id="cancel-now" />
                <Label htmlFor="cancel-now" className="font-normal cursor-pointer">Cancel now</Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem value="period_end" id="cancel-period-end" />
                <Label htmlFor="cancel-period-end" className="font-normal cursor-pointer">Cancel when the paid period ends</Label>
              </div>
            </RadioGroup>
          )}
          <ul className="list-disc pl-5 space-y-1 text-sm text-muted-foreground">
            {effects.map((e) => <li key={e}>{e}</li>)}
          </ul>
          <div>
            <Label htmlFor="cancel-reason">Reason (required, internal, not sent to the renter)</Label>
            <Textarea id="cancel-reason" rows={2} maxLength={500} className="mt-1.5 text-sm" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          {fee && (
            <div className="flex items-center gap-2">
              <Checkbox id="cancel-refund-fee" checked={refundFee} onCheckedChange={(v) => setRefundFee(v === true)} />
              <Label htmlFor="cancel-refund-fee" className="font-normal cursor-pointer">Refund the {fee} reserve fee as well, because we are the ones cancelling</Label>
            </div>
          )}
          {when === "now" && (
            <div className="flex items-center gap-2">
              <Checkbox id="cancel-archive" checked={archive} onCheckedChange={(v) => setArchive(v === true)} />
              <Label htmlFor="cancel-archive" className="font-normal cursor-pointer">Archive it too, so it leaves the main list</Label>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Keep Rental</Button>
          <Button variant="destructive" onClick={() => cancel.mutate()} disabled={cancel.isPending || reason.trim().length < 3}>
            {cancel.isPending ? "Cancelling…" : when === "period_end" ? "Cancel at Period End" : !refund ? "Cancel Rental" : fee && !refundFee ? `Cancel and Refund All but ${fee}` : "Cancel and Refund in Full"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
