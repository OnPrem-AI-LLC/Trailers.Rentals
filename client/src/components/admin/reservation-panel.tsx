import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Notice } from "@/components/brand";
import { DANGER_OUTLINE } from "@/components/admin/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import { yardClock } from "@shared/constants";
import { firstPaymentDueCents, formatCents } from "@shared/pricing";
import { reserveState } from "@shared/rental-rules";
import type { Rental } from "@shared/schema";

const MAX_HOURS = 168;

/** The reserve fee, its deadline, and more time for the renter. */
export default function ReservationPanel({ rental, onCancel }: { rental: Rental; onCancel: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [hours, setHours] = useState("24");
  const [reason, setReason] = useState("");
  const held = reserveState(rental) === "held";
  const count = Number(hours);
  const valid = Number.isInteger(count) && count >= 1 && count <= MAX_HOURS && reason.trim().length >= 3;

  const extend = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/rentals/${rental.id}/extend-hold`, { hours: count, reason: reason.trim() });
      return res.json() as Promise<{ rental: Rental; emailSent: boolean }>;
    },
    onSuccess: ({ rental: updated, emailSent }) => {
      for (const queryKey of [["/api/admin/rentals"], ["/api/admin/queue"], ["/api/admin/email-logs"]]) qc.invalidateQueries({ queryKey });
      toast({
        title: `Reserved until ${yardClock(updated.reservedUntil!)}`,
        description: emailSent ? "The renter was emailed the new time." : "The email to the renter could not be sent. Contact them yourself.",
        variant: emailSent ? undefined : "destructive",
      });
      setOpen(false);
      setReason("");
    },
    onError: (err) => toast({ title: "Not extended", description: serverMessage(err, "The reservation was not changed."), variant: "destructive" }),
  });

  return (
    <Notice tone={held ? "info" : "warning"} className="mt-4" title={`${held ? "Reserved until" : "Reservation ended"} ${yardClock(rental.reservedUntil!)}`}>
      <p>
        The renter paid the {formatCents(rental.reserveFeeAmount ?? 0)} reserve fee{rental.reservePaidAt ? ` on ${yardClock(rental.reservePaidAt)}` : ""}; {formatCents(firstPaymentDueCents(rental))} is left to pay.{" "}
        {rental.status === "pending_agreement"
          ? "They have changed terms to sign first. Signing holds the trailer for the full time again."
          : held
            ? "If it is not paid by then, the rental is cancelled by itself, the trailer is released and the fee is kept."
            : "A payment may still be processing in Stripe. Otherwise the rental is cancelled within a few minutes."}
      </p>
      {open ? (
        <div className="mt-3 space-y-2">
          <div className="grid gap-2 sm:grid-cols-[8rem_1fr]">
            <div>
              <Label htmlFor="extend-hours">Hours to add</Label>
              <Input id="extend-hours" type="number" min={1} max={MAX_HOURS} step={1} className="mt-1" value={hours} onChange={(e) => setHours(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="extend-reason">Reason (required, logged)</Label>
              <Input id="extend-reason" maxLength={500} className="mt-1" value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={!valid || extend.isPending} onClick={() => extend.mutate()}>{extend.isPending ? "Extending…" : "Extend and Email Renter"}</Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Extend the Hold</Button>
          <Button size="sm" variant="outline" className={DANGER_OUTLINE} onClick={onCancel}>Cancel Rental</Button>
        </div>
      )}
    </Notice>
  );
}
