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
import { formatCents } from "@shared/pricing";
import { refundDue } from "@shared/refund-rules";
import { isLive, neverPickedUp, trailerIsOut } from "@shared/rental-rules";

type When = "now" | "period_end";

export default function CancelRentalDialog({ rental, onClose }: { rental: Rental; onClose: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [when, setWhen] = useState<When>("now");
  const [reason, setReason] = useState("");
  const [archive, setArchive] = useState(false);
  const canWait = isLive(rental) && !!rental.stripeSubscriptionId;
  const out = trailerIsOut(rental);
  const unheard = rental.status === "pending_agreement" && !rental.agreementSentAt;

  const cancel = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rental.id}/cancel`, { when, reason: reason.trim(), ...(when === "now" ? { archive } : {}) });
      return res.json() as Promise<{ emailSent: boolean | null; endsAt?: string }>;
    },
    onSuccess: ({ emailSent, endsAt }) => {
      for (const queryKey of [["/api/admin/rentals"], ["/api/admin/trailers"], ["/api/admin/email-logs"], ["/api/rentals", rental.id]]) qc.invalidateQueries({ queryKey });
      toast({
        title: endsAt
          ? `Rental ends ${new Date(endsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: COMPANY.timeZone })}`
          : "Rental cancelled",
        description: emailSent === false ? "The email to the renter could not be sent. Contact them yourself." : emailSent ? "The renter was emailed." : undefined,
        variant: emailSent === false ? "destructive" : undefined,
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
        ...(rental.stripeSubscriptionId ? ["Monthly billing stops at once. The current month is not refunded."] : []),
        ...(isLive(rental) ? [out ? "The renter still has the trailer. It stays marked as rented until its return is confirmed." : "The trailer becomes available again."] : []),
        ...(rental.depositPaid && neverPickedUp(rental) ? [`The trailer was not picked up, so the whole first payment${refundDue(rental) != null ? ` of ${formatCents(refundDue(rental)!)}` : ""} is flagged for you to refund in Stripe. Nothing is refunded automatically.`]
          : rental.depositPaid ? [`The security deposit${rental.depositAmount != null ? ` of ${formatCents(rental.depositAmount)}` : ""} is flagged for you to refund in Stripe. Nothing is refunded automatically.`] : []),
        ...(rental.reserveFeeAmount && neverPickedUp(rental) ? [`The reserve fee of ${formatCents(rental.reserveFeeAmount)} is kept when the renter cancels. If you are the one cancelling, refund it in Stripe as well.`] : []),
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
            {cancel.isPending ? "Cancelling…" : when === "now" ? "Cancel Rental" : "Cancel at Period End"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
