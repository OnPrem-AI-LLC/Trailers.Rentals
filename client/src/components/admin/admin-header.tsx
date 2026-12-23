import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Menu, X } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { LogoPlate, PinstripeRule } from "@/components/brand";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { QueueGroup } from "@/components/admin/waiting-queue";
import { cn } from "@/lib/utils";

interface Section { href: string; label: string }

export const MAIN_SECTIONS: Section[] = [
  { href: "/admin", label: "Dashboard" },
  { href: "/admin/requests", label: "Applications" },
  { href: "/admin/rentals", label: "Rentals" },
  { href: "/admin/inventory", label: "Inventory" },
];

export const MORE_SECTIONS: Section[] = [
  { href: "/admin/driver-applications", label: "Drivers" },
  { href: "/admin/jobs", label: "Job listings" },
  { href: "/admin/contacts", label: "Contacts" },
  { href: "/admin/users", label: "Users" },
  { href: "/admin/content", label: "Content" },
  { href: "/admin/fmcsa", label: "FMCSA lookup" },
  { href: "/admin/email-logs", label: "Email log" },
  { href: "/admin/audit", label: "Audit log" },
];

const isHere = (href: string, path: string) => path === href || (href !== "/admin" && path.startsWith(`${href}/`));

const item = "inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap text-cream underline-offset-[6px] hover:text-gilt hover:underline";
const row = "flex min-h-12 w-full items-center gap-2 border-b border-brass/50 font-label text-2xl uppercase tracking-wider text-cream hover:text-gilt";

function Count({ n }: { n: number }) {
  if (!n) return null;
  return <span className="inline-block bg-gold px-1.5 py-0.5 text-lg leading-none text-ink">{n}<span className="sr-only"> waiting</span></span>;
}

/** The staff bar: one row, the sections, what is waiting. Takes the place of the public header on /admin. */
export default function AdminHeader() {
  const { logout } = useAuth();
  const [path, navigate] = useLocation();
  const [open, setOpen] = useState(false);
  const { data: queue } = useQuery<QueueGroup[]>({ queryKey: ["/api/admin/queue"], refetchOnMount: "always" });

  const waiting = (href: string) =>
    href === "/admin" ? 0 : (queue ?? []).flatMap((g) => g.items).filter((i) => i.href.startsWith(href)).length;
  const signOut = () => { void logout().then(() => navigate("/")); };
  const close = () => setOpen(false);

  return (
    <header className="band sticky top-0 z-50">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-5">
        <div className="flex h-14 items-center gap-4 lg:gap-6">
          <Link href="/admin" className="flex items-center gap-2.5 text-cream">
            <LogoPlate className="w-[54px] border border-brass p-0.5" />
            <span className="font-label text-2xl uppercase tracking-[0.07em] text-gilt">Admin</span>
          </Link>

          <nav aria-label="Admin" className="hidden flex-1 items-center gap-4 font-label text-xl uppercase tracking-[0.07em] md:flex lg:gap-6 lg:text-[1.375rem]">
            {MAIN_SECTIONS.map((s) => (
              <Link key={s.href} href={s.href} aria-current={isHere(s.href, path) ? "page" : undefined} className={cn(item, isHere(s.href, path) && "text-gilt underline decoration-2")}>
                {s.label}
                <Count n={waiting(s.href)} />
              </Link>
            ))}
            <DropdownMenu>
              <DropdownMenuTrigger className={cn(item, "uppercase", MORE_SECTIONS.some((s) => isHere(s.href, path)) && "text-gilt underline decoration-2")}>
                More <ChevronDown aria-hidden="true" className="h-4 w-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-52">
                {MORE_SECTIONS.map((s) => (
                  <DropdownMenuItem key={s.href} asChild className="lettering min-h-10 cursor-pointer text-xl text-heading">
                    <Link href={s.href}>{s.label}</Link>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <span className="ml-auto flex items-center gap-4 lg:gap-6">
              <Link href="/" className={cn(item, "max-lg:hidden")}>View website</Link>
              <button type="button" onClick={signOut} className={cn(item, "uppercase")}>Sign out</button>
            </span>
          </nav>

          <button
            type="button"
            className="ml-auto inline-flex min-h-11 items-center gap-2 px-1 font-label text-2xl uppercase tracking-wider text-cream md:hidden"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls="admin-menu"
            aria-label={open ? "Close menu" : "Open menu"}
          >
            {open ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
            Menu
          </button>
        </div>

        {open && (
          <nav id="admin-menu" aria-label="Admin menu" className="max-h-[calc(100dvh-4.5rem)] overflow-y-auto border-t border-brass pb-3 md:hidden">
            {[...MAIN_SECTIONS, ...MORE_SECTIONS].map((s) => (
              <Link key={s.href} href={s.href} onClick={close} aria-current={isHere(s.href, path) ? "page" : undefined} className={cn(row, isHere(s.href, path) && "text-gilt")}>
                {s.label}
                <Count n={waiting(s.href)} />
              </Link>
            ))}
            <Link href="/" onClick={close} className={row}>View website</Link>
            <button type="button" onClick={signOut} className={cn(row, "text-gilt")}>Sign out</button>
          </nav>
        )}
      </div>
      <PinstripeRule />
    </header>
  );
}
