import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare } from "lucide-react";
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
    <div className="bg-card border border-border rounded-xl p-5">
      <div className="flex items-center gap-2 mb-4">
        <MessageSquare className="w-4 h-4 text-primary" />
        <h2 className="font-bold text-sm uppercase tracking-wider">Notes &amp; Messages</h2>
      </div>
      {notes.length === 0 ? (
        <p className="text-sm text-muted-foreground italic mb-4">No notes or messages yet.</p>
      ) : (
        <div className="space-y-2 mb-4">
          {notes.map((n) => (
            <div key={n.id} className="bg-secondary/20 border border-border/50 rounded-lg p-3 text-sm">
              <p className="whitespace-pre-line">{n.body}</p>
              <p className="text-xs text-muted-foreground mt-1 flex items-center gap-2 flex-wrap">
                <span>{renterUserId && n.authorId === renterUserId ? renterName : "Admin"} · {new Date(n.createdAt).toLocaleString()}</span>
                <Badge variant="outline" className={`text-[10px] px-1.5 py-0 ${n.isShared ? "border-green-800 text-green-400" : ""}`}>
                  {n.isShared ? "Shared with renter" : "Internal"}
                </Badge>
              </p>
            </div>
          ))}
        </div>
      )}
      <Textarea aria-label="Add a note" rows={2} maxLength={1000} className="text-sm" placeholder={shared ? "Message to the renter" : "Internal note"} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="flex items-center gap-2 my-2">
        <Checkbox id="rental-note-shared" checked={shared} onCheckedChange={(v) => setShared(v === true)} />
        <Label htmlFor="rental-note-shared" className="text-xs font-normal text-muted-foreground cursor-pointer">Share with the renter. It shows on their dashboard; no email is sent.</Label>
      </div>
      <Button size="sm" variant="outline" disabled={!body.trim() || add.isPending} onClick={() => add.mutate()}>{shared ? "Send Message" : "Save Note"}</Button>
    </div>
  );
}
