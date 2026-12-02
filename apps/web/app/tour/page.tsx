"use client";
import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { useMeta } from "@/lib/meta";
import { useSession } from "@/lib/session";
import { TOUR, parseTour, type TourRole } from "@/lib/tour";
import type { MessageKey } from "@/messages/en";
import type { User } from "@/lib/types";
import { Alert, Button, Card, PageTitle, Skeleton, Tabs } from "@/components/ui";
import { Breadcrumbs } from "@/components/breadcrumbs";

function Tour() {
  const { t } = useI18n();
  const router = useRouter();
  const qc = useQueryClient();
  const meta = useMeta();
  const { user } = useSession();
  const params = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The address holds the role and step, so a step can be shared and the back button works.
  const { tour, index } = parseTour(params.get("role"), params.get("step"));
  const total = tour.steps.length;
  const step = tour.steps[index]!;
  const key = (part: "title" | "problem" | "solution", i = index) => t(`tour.${tour.role}.${i + 1}.${part}` as MessageKey);
  const go = (role: TourRole, n: number) => { setError(null); router.replace(`/tour?role=${role}&step=${n + 1}`, { scroll: false }); };

  const account = meta.demo ? meta.accounts.find((a) => a.role === tour.demoRole) : undefined;
  const alreadyThatRole = user?.role === tour.demoRole;

  async function openAsDemo() {
    if (!meta.demo || !account) return;
    setBusy(true); setError(null);
    try {
      const r = await post<{ user: User }>("/auth/login", { email: account.email, password: meta.password });
      qc.clear(); // nothing from a previously signed-in account may linger
      qc.setQueryData(["me"], r.user);
      router.push(step.href);
    } catch (e) { setError(friendlyError(e, t)); } finally { setBusy(false); }
  }

  return (
    <div>
      <Breadcrumbs items={[{ label: t("nav.tour") }]} />
      <PageTitle sub={t("tour.sub")}>{t("tour.title")}</PageTitle>
      <Tabs label={t("tour.roles")} value={tour.role} onChange={(r) => go(r, 0)} tabs={TOUR.map((x) => ({ id: x.role, label: t(`tour.role.${x.role}` as MessageKey) }))} />

      <div className="mt-5 grid gap-5 md:grid-cols-[18rem_1fr]">
        <nav aria-label={t("tour.steps")}>
          <ol className="space-y-2">
            {tour.steps.map((_, i) => (
              <li key={i}>
                <button type="button" onClick={() => go(tour.role, i)} aria-current={i === index ? "step" : undefined}
                  className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left text-sm transition-colors ${i === index ? "border-primary bg-primary/10" : "border-line bg-surface hover:border-primary/50"}`}>
                  <span aria-hidden="true" className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-semibold ${i <= index ? "bg-primary text-white" : "bg-bg text-muted"}`}>{i + 1}</span>
                  <span className="font-medium text-secondary">{key("title", i)}</span>
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <Card className="self-start">
          <div className="h-1.5 overflow-hidden rounded-full bg-line" aria-hidden="true"><div className="h-full bg-primary transition-all duration-300" style={{ width: `${((index + 1) / total) * 100}%` }} /></div>
          <div aria-live="polite">
            <p className="mt-3 text-sm text-muted">{t("tour.step", { n: index + 1, total })}</p>
            <h2 className="mt-1 text-xl font-semibold text-secondary">{key("title")}</h2>
            <dl className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="rounded-md border border-line bg-bg p-3"><dt className="text-sm font-semibold text-secondary">{t("tour.problem")}</dt><dd className="mt-1 text-sm">{key("problem")}</dd></div>
              <div className="rounded-md border border-primary/30 bg-primary/5 p-3"><dt className="text-sm font-semibold text-primary">{t("tour.solution")}</dt><dd className="mt-1 text-sm">{key("solution")}</dd></div>
            </dl>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            {step.public || alreadyThatRole ? (
              <Link href={step.href} className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-white hover:bg-primary-hover">{t("tour.open")}</Link>
            ) : account ? (
              <Button loading={busy} onClick={openAsDemo}>{t("tour.openAs", { role: account.label })}</Button>
            ) : (
              <>
                <Link href={step.href} className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-white hover:bg-primary-hover">{t("tour.open")}</Link>
                <span className="text-sm text-muted">{t("tour.needsSignIn")}</span>
              </>
            )}
          </div>
          {error && <Alert tone="danger" className="mt-3">{error}</Alert>}

          <div className="mt-5 flex justify-between border-t border-line pt-4">
            <Button variant="secondary" size="sm" disabled={index === 0} onClick={() => go(tour.role, index - 1)}>{t("tour.prev")}</Button>
            <Button variant="secondary" size="sm" disabled={index === total - 1} onClick={() => go(tour.role, index + 1)}>{t("tour.next")}</Button>
          </div>
        </Card>
      </div>
    </div>
  );
}

export default function TourPage() {
  return <Suspense fallback={<Skeleton className="h-64" />}><Tour /></Suspense>;
}
