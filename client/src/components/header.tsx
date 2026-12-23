import { Fragment, lazy, Suspense, useState } from "react";
import type { ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { Menu, Phone, X } from "lucide-react";
import { COMPANY, PHONE_HREF, YARD } from "@shared/constants";
import { LANDING_LIST } from "@shared/seo";
import { CallTheYard, LogoPlate, PinstripeRule, RentButton, SectionLink } from "@/components/brand";
import { cn } from "@/lib/utils";

// Staff only, so it stays out of the public bundle.
const AdminHeader = lazy(() => import("@/components/admin/admin-header"));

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

// Someone filling in, signing, paying or checking in is already renting: the
// bar offers help there instead of a button that leads out of the form.
const RENTING = /^\/(apply|agreement|pickup|return|applications)\/|^\/dashboard\/(sign-agreement|payment|engine-hours)\//;

/** Help for someone partway through: the yard's number, or its email while there is none. */
function Help({ className }: { className?: string }) {
  if (PHONE_HREF) return <CallTheYard className={className} />;
  return (
    <a href={`mailto:${COMPANY.email}`} className={cn("lettering inline-flex min-h-11 items-center text-xl text-gilt underline-offset-[6px] hover:underline", className)}>
      Email the yard
    </a>
  );
}

export default function Header() {
  const { isAdmin } = useAuth();
  const [path] = useLocation();
  return isAdmin && /^\/admin(\/|$)/.test(path) ? <Suspense fallback={<div className="band h-[65px]" />}><AdminHeader /></Suspense> : <PublicHeader renting={RENTING.test(path)} />;
}

function PublicHeader({ renting }: { renting: boolean }) {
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
          <div className="hidden shrink-0 items-center gap-6 text-center md:flex">
            {renting ? <Help className="text-right" /> : (
              <>
                <CallTheYard />
                <RentButton href="/#trailers" tone="gold" className="px-6">Rent a trailer</RentButton>
              </>
            )}
          </div>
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
                <Dotted
                  items={[
                    <Link key="account" href={account.href} className={navLink}>{account.label}</Link>,
                    <button key="signout" type="button" onClick={handleLogout} className={cn(navLink, "uppercase")}>Sign Out</button>,
                  ]}
                />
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
          {renting ? <Help className="text-right md:hidden" /> : (
            <>
              {PHONE_HREF && (
                <a href={PHONE_HREF} aria-label={`Call the yard, ${COMPANY.phone}`} className="inline-flex min-h-11 items-center gap-1.5 px-1 font-label text-2xl uppercase tracking-wider text-gilt md:hidden">
                  <Phone aria-hidden="true" className="h-5 w-5" /> Call
                </a>
              )}
              <RentButton href="/#trailers" tone="gold" onClick={closeMenu} className="h-12 px-5 text-2xl md:hidden">
                Rent a trailer
              </RentButton>
            </>
          )}
        </div>

        {/* Mobile nav */}
        {mobileOpen && (
          <nav id="mobile-menu" aria-label="Menu" className="max-h-[calc(100dvh-9.5rem)] overflow-y-auto border-t border-brass pb-3 md:hidden">
            {PHONE_HREF && <a href={PHONE_HREF} onClick={closeMenu} className={cn(menuLink, "text-gilt")}>Call the yard: {COMPANY.phone}</a>}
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
