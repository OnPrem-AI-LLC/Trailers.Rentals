export const RENTAL_STATUS_STYLES: Record<string, { label: string; cls: string }> = {
  pending_agreement: { label: "Pending Agreement", cls: "text-yellow-400 bg-yellow-950 border-yellow-800" },
  pending_payment:   { label: "Pending Payment",   cls: "text-orange-400 bg-orange-950 border-orange-800" },
  active:            { label: "Active",             cls: "text-green-400 bg-green-950 border-green-800" },
  active_in_use:     { label: "In Use",             cls: "text-blue-400 bg-blue-950 border-blue-800" },
  completed:         { label: "Completed",          cls: "text-muted-foreground bg-muted border-border" },
  cancelled:         { label: "Cancelled",          cls: "text-red-400 bg-red-950 border-red-800" },
};
