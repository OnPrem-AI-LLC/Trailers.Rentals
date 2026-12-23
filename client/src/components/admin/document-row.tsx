import { useMutation } from "@tanstack/react-query";
import { ExternalLink, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, serverMessage } from "@/lib/queryClient";
import type { Document } from "@shared/schema";
import { docLabel } from "@shared/documents";

/** A file, and the button that removes it. The signed records of a rental have none. */
export default function DocumentRow({ doc, onRemoved }: { doc: Document; onRemoved: () => void }) {
  const { toast } = useToast();
  const removeMut = useMutation({
    mutationFn: () => apiRequest("DELETE", `/api/admin/documents/${doc.id}`),
    onSuccess: () => { toast({ title: "Document removed" }); onRemoved(); },
    onError: (err: unknown) => toast({ title: "Not removed", description: serverMessage(err, "Please try again."), variant: "destructive" }),
  });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border border-border bg-background px-3 py-2 text-sm">
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-[0.8125rem] text-muted-foreground">
          {docLabel(doc.type)} · {new Date(doc.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}
        </p>
        <a href={doc.url} target="_blank" rel="noreferrer" className="flex min-h-11 items-center gap-1.5 font-semibold text-primary underline underline-offset-4 hover:decoration-2 md:min-h-7">
          <ExternalLink className="h-4 w-4 shrink-0" />
          <span className="truncate">{doc.fileName}</span>
        </a>
      </div>
      {doc.isAdminOnly ? <Badge variant="warning">Admin only</Badge> : doc.reviewedAt && <Badge variant="success">Reviewed</Badge>}
      {!doc.rentalId && (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <button type="button" disabled={removeMut.isPending} title="Remove" aria-label={`Remove ${doc.fileName}`} className="grid h-11 w-11 shrink-0 place-items-center text-destructive hover:bg-danger-soft">
              <Trash2 className="h-4 w-4" />
            </button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove this document for good?</AlertDialogTitle>
              <AlertDialogDescription>
                {docLabel(doc.type)}, {doc.fileName}, is deleted and cannot be brought back. The audit log keeps a record.
                {!doc.isAdminOnly && " If it is a certificate we need and there is no other copy, the renter has to upload one and submit again. They get no email about it."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep Document</AlertDialogCancel>
              <AlertDialogAction onClick={() => removeMut.mutate()}>Remove Document</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
