import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { Document } from "@shared/schema";
import { docLabel } from "@shared/documents";

export default function DocumentRow({ doc }: { doc: Document }) {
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
      {doc.isAdminOnly && <Badge variant="warning">Admin only</Badge>}
    </div>
  );
}
