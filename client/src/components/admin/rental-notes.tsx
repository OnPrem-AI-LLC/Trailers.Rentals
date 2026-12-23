import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Panel } from "@/components/brand";
import { INSET } from "@/components/admin/kit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import type { AdminNote } from "@shared/schema";

/** Internal notes on a rental together with the messages the renter writes and reads on their dashboard. */
export default function RentalNotes({ rentalId, renterName, renterUserId }: { rentalId: string; renterName: string; renterUserId: string | null }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const [shared, setShared] = useState(false);
  const { data: notes = [] } = useQuery<AdminNote[]>({
    queryKey: ["/api/admin/notes", "rental", rentalId],
    queryFn: async () => (await apiRequest("GET", `/api/admin/notes/rental/${rentalId}`)).json(),
    refetchOnMount: "always",
  });

  const add = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/notes", { entityType: "rental", entityId: rentalId, body: body.trim(), isShared: shared }),
    onSuccess: () => {
      setBody("");
      setShared(false);
      qc.invalidateQueries({ queryKey: ["/api/admin/notes", "rental", rentalId] });
      qc.invalidateQueries({ queryKey: ["/api/admin/rentals", rentalId] });
    },
    onError: (err) => toast({ title: "Not saved", description: serverMessage(err, "Please try again."), variant: "destructive" }),
  });

  return (
    <Panel title="Notes &amp; Messages">
      {notes.length === 0 ? (
        <p className="text-sm mb-4 text-muted-foreground">No notes or messages yet.</p>
      ) : (
        <div className="space-y-2 mb-4">
          {notes.map((n) => (
            <div key={n.id} className={`text-sm ${INSET}`}>
              <p className="whitespace-pre-line break-words text-[0.9375rem]">{n.body}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[0.8125rem] text-muted-foreground">
                <span>{renterUserId && n.authorId === renterUserId ? renterName : "Admin"} · {new Date(n.createdAt).toLocaleString()}</span>
                <Badge variant={n.isShared ? "success" : "secondary"}>
                  {n.isShared ? "Shared with renter" : "Internal"}
                </Badge>
              </div>
            </div>
          ))}
        </div>
      )}
      <Textarea aria-label="Add a note" rows={2} maxLength={1000} className="text-sm" placeholder={shared ? "Message to the renter" : "Internal note"} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="my-3 flex items-center gap-2.5">
        <Checkbox id="rental-note-shared" checked={shared} onCheckedChange={(v) => setShared(v === true)} />
        <Label htmlFor="rental-note-shared" className="cursor-pointer text-sm font-normal leading-snug">Share with the renter. It shows on their dashboard; no email is sent.</Label>
      </div>
      <Button size="sm" variant="outline" disabled={!body.trim() || add.isPending} onClick={() => add.mutate()}>{shared ? "Send Message" : "Save Note"}</Button>
    </Panel>
  );
}
