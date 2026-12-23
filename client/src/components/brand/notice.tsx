import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const TONES = {
  success: "border-success bg-success-soft text-success",
  warning: "border-warning bg-warning-soft text-warning",
  danger: "border-destructive bg-danger-soft text-destructive",
  info: "border-maroon bg-secondary text-heading",
  plain: "border-input bg-secondary text-foreground",
};

interface NoticeProps {
  tone?: keyof typeof TONES;
  title?: ReactNode;
  children?: ReactNode;
  className?: string;
}

/** A flagged message box: approved, action needed, refused, for information. */
export function Notice({ tone = "plain", title, children, className }: NoticeProps) {
  return (
    <div className={cn("break-words border border-l-8 px-4 py-3 text-[0.9375rem]", TONES[tone], className)}>
      {title && <p className="font-bold">{title}</p>}
      {children && <div className="text-ink">{children}</div>}
    </div>
  );
}
