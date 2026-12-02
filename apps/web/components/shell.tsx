"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { patch } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useSession, useSignOut, ADMIN_ROLES, STAFF_ROLES } from "@/lib/session";
import { NotificationBell } from "@/components/notification-bell";
import { DemoBanner } from "@/components/demo-banner";
import type { MessageKey } from "@/messages/en";
import type { Role } from "@/lib/types";

type Item = { href: string; label: MessageKey };
function navFor(role: Role | undefined): Item[] {
  const find: Item = { href: "/doctors", label: "nav.findDoctors" };
  const specs: Item = { href: "/specializations", label: "nav.specialities" };
  const tour: Item = { href: "/tour", label: "nav.tour" };
  if (!role) return [find, specs, tour];
  if (role === "PATIENT") return [find, specs, { href: "/appointments", label: "nav.myAppointments" }, { href: "/prescriptions", label: "nav.prescriptions" }, { href: "/family", label: "nav.family" }, { href: "/support", label: "nav.help" }, tour];
  if (role === "DOCTOR") return [{ href: "/doctor", label: "nav.dashboard" }, { href: "/doctor/schedule", label: "nav.schedule" }, { href: "/doctor/profile", label: "nav.profile" }, { href: "/doctor/reviews", label: "nav.reviews" }, { href: "/doctor/earnings", label: "nav.earnings" }, { href: "/support", label: "nav.help" }];
  if (STAFF_ROLES.includes(role)) return [{ href: "/org", label: "nav.organizations" }, { href: "/support", label: "nav.help" }];
  if (role === "SUPPORT_AGENT") return [{ href: "/admin/support", label: "nav.support" }, { href: "/admin/users", label: "nav.users" }];
  if (ADMIN_ROLES.includes(role)) return [{ href: "/admin", label: "nav.overview" }, { href: "/admin/verifications", label: "nav.verifications" }, { href: "/admin/refunds", label: "nav.refunds" }, { href: "/admin/support", label: "nav.support" }, { href: "/admin/users", label: "nav.users" }, { href: "/admin/reviews", label: "nav.moderation" }, { href: "/admin/audit", label: "nav.audit" }];
  return [find];
}

export function Shell({ children }: { children: React.ReactNode }) {
  const { t, locale, setLocale } = useI18n();
  const { user } = useSession();
  const signOut = useSignOut();
  const path = usePathname();
  const items = navFor(user?.role);

  async function chooseLocale(l: "en" | "hi") {
    setLocale(l);
    if (user) await patch("/users/me", { locale: l }).catch(() => undefined); // remember it on the account; the page already switched
  }

  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2">{t("nav.skip")}</a>
      <DemoBanner />
      <header className="border-b border-line bg-surface">
        <nav className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" aria-label={t("nav.main")}>
          <Link href="/" className="mr-2 text-lg font-semibold text-secondary">Doctor<span className="text-primary">Connect</span></Link>
          <ul className="flex flex-1 flex-wrap items-center gap-1">
            {items.map((i) => {
              const active = path === i.href || (i.href !== "/" && path.startsWith(`${i.href}/`));
              return (
                <li key={i.href}>
                  <Link href={i.href} aria-current={active ? "page" : undefined} className={`rounded-md px-3 py-2 text-sm font-medium hover:bg-bg ${active ? "text-primary" : "text-ink"}`}>{t(i.label)}</Link>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center gap-2">
            <div role="group" aria-label={t("nav.language")} className="flex overflow-hidden rounded-md border border-line text-sm">
              {(["en", "hi"] as const).map((l) => (
                <button key={l} type="button" onClick={() => chooseLocale(l)} aria-pressed={locale === l} lang={l} className={`px-2.5 py-1.5 ${locale === l ? "bg-primary text-white" : "bg-surface text-ink hover:bg-bg"}`}>{l === "en" ? "EN" : "हिं"}</button>
              ))}
            </div>
            {user ? (
              <>
                <NotificationBell />
                <Link href="/account" className="rounded-md px-3 py-2 text-sm font-medium text-ink hover:bg-bg">{user.fullName.split(" ")[0]}</Link>
                <button type="button" onClick={signOut} className="rounded-md px-3 py-2 text-sm font-medium text-primary hover:bg-bg">{t("nav.signOut")}</button>
              </>
            ) : (
              <Link href="/login" className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-white hover:bg-primary-hover">{t("nav.signIn")}</Link>
            )}
          </div>
        </nav>
      </header>
      <main id="main" className="mx-auto max-w-6xl px-4 py-8">{children}</main>
      <footer className="mx-auto max-w-6xl px-4 pb-10 text-xs text-muted">{t("footer.note")}</footer>
    </>
  );
}

