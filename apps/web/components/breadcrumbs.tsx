"use client";
import Link from "next/link";
import { useI18n } from "@/lib/i18n";

/** Where you are, with a way back up. The last item is the current page and is not a link. */
export function Breadcrumbs({ items }: { items: { label: string; href?: string }[] }) {
  const { t } = useI18n();
  const all = [{ label: t("crumbs.home"), href: "/" }, ...items];
  return (
    <nav aria-label={t("crumbs.label")} className="mb-4 text-sm">
      <ol className="flex flex-wrap items-center gap-1 text-muted">
        {all.map((c, i) => (
          <li key={`${c.label}-${i}`} className="flex items-center gap-1">
            {i > 0 && <span aria-hidden="true">/</span>}
            {c.href && i < all.length - 1 ? <Link href={c.href} className="rounded px-1 text-primary hover:underline">{c.label}</Link> : <span aria-current="page" className="px-1">{c.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}
