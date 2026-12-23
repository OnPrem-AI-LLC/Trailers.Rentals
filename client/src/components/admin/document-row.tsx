import { ExternalLink, FileText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { Document } from "@shared/schema";
import { docLabel } from "@shared/documents";

export default function DocumentRow({ doc }: { doc: Document }) {
  return (
    <div className="flex items-center gap-3 text-sm bg-muted/40 rounded-lg px-3 py-2">
      <FileText className="w-4 h-4 text-muted-foreground flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-0.5">
          <span className="text-xs text-muted-foreground">{docLabel(doc.type)}</span>
          <span className="text-[10px] text-muted-foreground/60">·</span>
          <span className="text-[10px] text-muted-foreground/60">
            {new Date(doc.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}
          </span>
        </div>
        <a href={doc.url} target="_blank" rel="noreferrer" className="text-primary hover:underline flex items-center gap-1 truncate">
          <ExternalLink className="w-3 h-3 flex-shrink-0" />
          <span className="truncate">{doc.fileName}</span>
        </a>
      </div>
      {doc.isAdminOnly && (
        <Badge className="text-xs bg-yellow-950 text-yellow-400 border border-yellow-800 flex-shrink-0">Admin only</Badge>
      )}
    </div>
  );
}
