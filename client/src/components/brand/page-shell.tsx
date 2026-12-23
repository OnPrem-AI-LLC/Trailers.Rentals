import type { ReactNode } from "react";
import Header from "@/components/header";
import Footer from "@/components/footer";
import { cn } from "@/lib/utils";

interface PageShellProps {
  children: ReactNode;
  /** Column width: narrow for one form, medium for reading, wide for lists and admin. */
  width?: "narrow" | "medium" | "wide";
  /** Leave the footer off (token pages, admin). */
  footer?: boolean;
  className?: string;
}

const WIDTHS = { narrow: "max-w-xl", medium: "max-w-4xl", wide: "max-w-[1200px]" };

/** Header, one centred column, footer. Put a PageTitle first inside it. */
export function PageShell({ children, width = "wide", footer = true, className }: PageShellProps) {
  return (
    <div className="flex min-h-screen flex-col">
      <Header />
      <main className={cn("mx-auto w-full flex-1 px-5 pb-12 pt-7", WIDTHS[width], className)}>{children}</main>
      {footer && <Footer />}
    </div>
  );
}
