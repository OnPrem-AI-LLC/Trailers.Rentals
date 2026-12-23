import { Fragment, useState } from "react";
import type { ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { LogOut, Menu, X } from "lucide-react";
import { COMPANY, YARD } from "@shared/constants";
import { LANDING_LIST } from "@shared/seo";
import { LogoPlate, PinstripeRule, RentButton, SectionLink } from "@/components/brand";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/#trailers", label: "Trailers" },
  ...LANDING_LIST.map((l) => ({ href: l.path, label: l.nav })),
  { href: "/services", label: "Services" },
  { href: "/jobs", label: "Hiring" },
];

const navLink =
  "inline-flex min-h-11 items-center whitespace-nowrap text-cream underline-offset-[6px] hover:text-gilt hover:underline";

const menuLink =
  "flex min-h-12 w-full items-center border-b border-brass/50 font-label text-2xl uppercase tracking-wider text-cream hover:text-gilt";

function Dot() {
  return <i aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-gilt" />;
}

/** Nav items with a gold dot between them. */
function Dotted({ items }: { items: ReactNode[] }) {
  return (
    <>
      {items.map((item, i) => (
        <Fragment key={i}>
          {i > 0 && <Dot />}
          {item}
        </Fragment>
      ))}
    </>
  );
}

export default function Header() {
  const { user, isAdmin, logout } = useAuth();
  const [, navigate] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeMenu = () => setMobileOpen(false);

  const handleLogout = async () => {
    await logout();
    navigate("/");
  };

  const account = user
    ? { href: isAdmin ? "/admin" : "/dashboard", label: isAdmin ? "Admin Portal" : "Dashboard" }
    : null;

  // The name row scrolls away and the nav row stays: the negative top offset
  // is the height of the name row, so keep the two in step.
  return (
    <header className="band sticky -top-[84px] z-50 md:-top-[96px]">
      <div className="mx-auto max-w-[1200px] px-4 sm:px-5">
        <div className="flex h-[84px] items-center justify-between gap-4 md:h-[96px]">
          <Link href="/" className="flex min-w-0 items-center gap-3 text-cream sm:gap-3.5">
            <LogoPlate className="w-[78px] border-2 border-brass p-1 md:w-[96px]" />
            <span className="min-w-0">
              <span className="block font-display text-[clamp(1.0625rem,2.75vw,2.0625rem)] uppercase leading-[1.1]">{COMPANY.name}</span>
              <span className="mt-1 block font-label text-[clamp(1.1875rem,2vw,1.5625rem)] uppercase leading-[1.1] tracking-[0.09em] text-gilt">
                {YARD.cityState} · I-81 Exit 5
              </span>
            </span>
          </Link>
          <RentButton href="/#trailers" tone="gold" className="hidden px-6 md:inline-flex">
            Rent a trailer
          </RentButton>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-brass py-1.5 md:py-0">
          {/* Desktop nav */}
          <nav
            aria-label="Main"
            className="hidden w-full items-center gap-2.5 font-label text-xl uppercase tracking-[0.07em] md:flex lg:gap-4 lg:text-[1.4375rem]"
          >
            <Dotted
              items={NAV.map((n) => (
                <SectionLink key={n.href} href={n.href} className={navLink}>{n.label}</SectionLink>
              ))}
            />
            <span className="ml-auto flex items-center gap-2.5 lg:gap-4">
              {account ? (
                <>
                  <Link href={account.href} className={navLink}>{account.label}</Link>
                  <span className="hidden max-w-[10rem] truncate font-sans text-sm normal-case tracking-normal text-muted-foreground lg:inline">
                    {user!.firstName}
                  </span>
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="grid h-11 w-11 place-items-center text-cream hover:text-gilt"
                    title="Sign out"
                    aria-label="Sign out"
                  >
                    <LogOut className="h-5 w-5" />
                  </button>
                </>
              ) : (
                <Dotted
                  items={[
                    <Link key="signup" href="/signup" className={navLink}>Create Account</Link>,
                    <Link key="login" href="/login" className={navLink}>Sign In</Link>,
                  ]}
                />
              )}
            </span>
          </nav>

          {/* Phone: menu on the left, rent on the right */}
          <button
            type="button"
            className="-ml-1 inline-flex min-h-11 items-center gap-2 px-1 font-label text-2xl uppercase tracking-wider text-cream md:hidden"
            onClick={() => setMobileOpen(!mobileOpen)}
            aria-expanded={mobileOpen}
            aria-controls="mobile-menu"
            aria-label={mobileOpen ? "Close menu" : "Open menu"}
          >
            {mobileOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
            Menu
          </button>
          <RentButton href="/#trailers" tone="gold" onClick={closeMenu} className="h-12 px-5 text-2xl md:hidden">
            Rent a trailer
          </RentButton>
        </div>

        {/* Mobile nav */}
        {mobileOpen && (
          <nav id="mobile-menu" aria-label="Menu" className="max-h-[calc(100dvh-9.5rem)] overflow-y-auto border-t border-brass pb-3 md:hidden">
            {NAV.map((n) => (
              <SectionLink key={n.href} href={n.href} onClick={closeMenu} className={menuLink}>{n.label}</SectionLink>
            ))}
            {account ? (
              <>
                <Link href={account.href} onClick={closeMenu} className={menuLink}>{account.label}</Link>
                <button type="button" onClick={() => { handleLogout(); closeMenu(); }} className={cn(menuLink, "text-gilt")}>
                  Sign Out
                </button>
              </>
            ) : (
              <>
                <Link href="/signup" onClick={closeMenu} className={menuLink}>Create Account</Link>
                <Link href="/login" onClick={closeMenu} className={cn(menuLink, "text-gilt")}>Sign In</Link>
              </>
            )}
          </nav>
        )}
      </div>
      <PinstripeRule />
    </header>
  );
}
