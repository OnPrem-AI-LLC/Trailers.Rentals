import type { ReactNode } from "react";
import { COMPANY } from "@shared/constants";
import { AWAITING_PICKUP_LABEL, awaitingPickup } from "@shared/rental-rules";
import type { Rental } from "@shared/schema";
import { BackLink, PageTitle, UnitTag } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { RENTAL_STATUS_STYLES } from "@/lib/admin-rental-status";
import { cn } from "@/lib/utils";

// The pieces the staff screens share: one page frame, one stat tile, one filter
// row, one ruled list. Plainer and tighter than the public pages.

export type StatusVariant = NonNullable<BadgeProps["variant"]>;

/** Column heads of a hand-written table, in the same lettering as ui/table. */
export const TH = "whitespace-nowrap px-3 py-2.5 text-left font-label text-lg font-normal uppercase leading-none tracking-wider text-heading";

/** The caption over a value or a block inside a panel. */
export const CAPTION = "text-[0.8125rem] font-semibold text-muted-foreground";

/** Rows under each other in one bordered sheet, ruled apart. */
export const RULED = "divide-y divide-border border-2 border-maroon bg-card";

/** A box set into a panel. */
export const INSET = "border border-border bg-background p-3";

/** Outline buttons that undo or remove something, and ones that put it back. */
export const DANGER_OUTLINE = "border-destructive text-destructive hover:bg-danger-soft hover:text-destructive";
export const SUCCESS_OUTLINE = "border-success text-success hover:bg-success-soft hover:text-success";

/** A plain select element, matched to the Input component. */
export const NATIVE_SELECT = "h-11 w-full border border-input bg-card px-3 text-base font-medium text-card-foreground md:text-sm";

interface AdminPageProps {
  title: ReactNode;
  /** Only on a page inside a section: the sections themselves are in the header. */
  back?: { href: string; label: string };
  tag?: ReactNode;
  lead?: ReactNode;
  actions?: ReactNode;
  width?: "medium" | "wide";
  children: ReactNode;
}

export function AdminPage({ title, back, tag, lead, actions, width = "wide", children }: AdminPageProps) {
  return (
    <PageShell width={width} footer={false} className="pt-4">
      <PageTitle
        title={title}
        tag={tag}
        lead={lead}
        actions={actions}
        kicker={back && 
          <BackLink href={back.href}>{back.label}</BackLink>
        }
      />
      {children}
      <p className="mt-10 border-t border-border pt-3 text-sm text-muted-foreground">© {new Date().getFullYear()} {COMPANY.name}</p>
    </PageShell>
  );
}

export function StatTile({ label, value, sub, highlight }: { label: string; value: ReactNode; sub?: string; highlight?: boolean }) {
  return (
    <div className={cn("min-w-0 border-2 border-maroon bg-card px-3 py-2.5", highlight && "border-l-8")}>
      <p className={CAPTION}>{label}</p>
      <p className={cn("mt-1 font-display text-2xl leading-tight", highlight && "text-primary")}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

interface FilterRowProps {
  label: string;
  options: { value: string; label: string; count?: number }[];
  value: string;
  onChange: (value: string) => void;
}

/** One button per status; the chosen one is painted. */
export function FilterRow({ label, options, value, onChange }: FilterRowProps) {
  return (
    <div role="group" aria-label={label} className="mb-5 flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "lettering inline-flex min-h-11 items-center gap-1.5 border-2 border-primary px-3 text-lg transition-colors md:min-h-9",
            value === o.value ? "bg-primary text-primary-foreground" : "bg-card text-primary hover:bg-accent",
          )}
        >
          {o.label}
          {o.count !== undefined && <span>({o.count})</span>}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="border-2 border-dashed border-input px-4 py-12 text-center">
      <p className="font-bold">{title}</p>
      {children && <div className="mt-1 text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

const RENTAL_STATUS_VARIANT: Record<string, StatusVariant> = {
  pending_agreement: "warning",
  pending_payment: "warning",
  active: "success",
  active_in_use: "info",
  completed: "secondary",
  cancelled: "destructive",
};

export function RentalStatusBadge({ rental, suffix = "", large }: { rental: Pick<Rental, "status" | "depositPaid" | "pickedUpAt" | "pickupConfirmedAt">; suffix?: string; large?: boolean }) {
  const { status } = rental;
  const waiting = awaitingPickup(rental);
  return (
    <Badge variant={waiting ? "warning" : RENTAL_STATUS_VARIANT[status] ?? "secondary"} className={cn("shrink-0", large && "text-lg")}>
      {waiting ? AWAITING_PICKUP_LABEL : RENTAL_STATUS_STYLES[status]?.label ?? status}{suffix}
    </Badge>
  );
}

/** "general_freight" as "General freight": a stored key the way a person would write it. */
export function humanize(key: string): string {
  const words = key.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Outcome of an email, the same on every screen. Skipped means it was never sent, so it asks for a look. */
export function EmailStatusBadge({ status }: { status: string }) {
  return <Badge variant={status === "sent" ? "success" : status === "failed" ? "destructive" : "warning"}>{status}</Badge>;
}

/** The unit's number on its plate, sized for a list row. `label` is as the server names it: "2014 Wabash Dry Van, unit 5821". */
export function RowUnit({ label }: { label: string }) {
  const [, unit] = label.split(", unit ");
  return <UnitTag unit={unit} className="min-w-[70px] self-start text-[1.375rem] [&>span]:text-base" />;
}

/** The same label without the number the plate already shows. */
export const withoutUnit = (label: string) => label.split(", unit ")[0];

/** Dated lines of an audit trail. */
export function AuditList({ entries }: { entries: { id: string; date: string; text: ReactNode }[] }) {
  return (
    <ul className="max-h-96 divide-y divide-border overflow-y-auto text-sm">
      {entries.map((e) => (
        <li key={e.id} className="py-2 sm:flex sm:gap-4">
          <span className="block shrink-0 text-[0.8125rem] tabular-nums text-muted-foreground sm:w-44 sm:leading-5">{e.date}</span>
          <span className="min-w-0 break-words">{e.text}</span>
        </li>
      ))}
    </ul>
  );
}
