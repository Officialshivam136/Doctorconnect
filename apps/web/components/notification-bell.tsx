"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";

/** The inbox link with an unread count. Checks once a minute, only while the tab is visible. */
export function NotificationBell() {
  const { t } = useI18n();
  const path = usePathname();
  const q = useQuery({
    queryKey: ["unread-count"],
    queryFn: () => api<{ count: number }>("/notifications/unread-count"),
    meta: { quiet: true }, // a header widget: never send the person anywhere if it cannot load
    refetchInterval: (query) => (query.state.status === "error" ? false : 60_000), refetchIntervalInBackground: false, staleTime: 15_000,
  });
  const n = q.data?.count ?? 0;
  return (
    <Link href="/notifications" aria-current={path === "/notifications" ? "page" : undefined} className="relative rounded-md px-3 py-2 text-sm font-medium text-ink hover:bg-bg">
      {t("nav.notifications")}
      {n > 0 && <><span aria-hidden="true" className="ml-1.5 inline-block min-w-5 rounded-full bg-primary px-1.5 py-0.5 text-center text-xs font-semibold leading-none text-white">{n > 99 ? "99+" : n}</span><span className="sr-only"> {t("notif.unread", { n })}</span></>}
    </Link>
  );
}
