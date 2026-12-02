"use client";
import { use } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { friendlyError, isNotFound } from "@/lib/errors";
import { rupees } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { ClinicPublic } from "@/lib/types";
import { Alert, Badge, Card, EmptyState, LinkButton, PageTitle, Section, Skeleton } from "@/components/ui";
import { Breadcrumbs } from "@/components/breadcrumbs";

export default function ClinicPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { t } = useI18n();
  const q = useQuery({ queryKey: ["clinic", id], queryFn: () => api<ClinicPublic>(`/clinics/${id}`) });

  if (q.isPending) return <div aria-busy="true"><Skeleton className="h-10 w-72" /><Skeleton className="mt-4 h-40" /></div>;
  if (q.error) return isNotFound(q.error) ? <EmptyState title={t("clinic.notFound")} action={<LinkButton href="/doctors">{t("nav.findDoctors")}</LinkButton>} /> : <Alert tone="danger">{friendlyError(q.error, t)}</Alert>;
  const c = q.data;
  return (
    <div className="max-w-3xl">
      <Breadcrumbs items={[{ label: t("nav.findDoctors"), href: "/doctors" }, { label: c.name }]} />
      <PageTitle sub={c.organization ? t("clinic.partOf", { name: c.organization.name }) : undefined}>{c.name}</PageTitle>
      <Card>
        <p className="text-sm font-semibold text-secondary">{t("clinic.address")}</p>
        <p className="mt-1 text-sm">{c.addressLine}, {c.locality}, {c.city}, {c.state} {c.pincode}</p>
      </Card>
      <Section title={t("clinic.doctors")}>
        <ul className="space-y-3">
          {c.doctors.map((d) => (
            <li key={d.id}>
              <Card className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-semibold text-secondary"><Link href={`/doctors/${d.id}`} className="hover:underline">{d.name}</Link></h3>
                  <p className="flex flex-wrap gap-x-2 text-sm">{d.specializations.map((s) => <Link key={s.slug} href={`/specializations/${s.slug}`} className="text-primary underline">{s.name}</Link>)}</p>
                  <p className="mt-1 text-sm text-muted">{t("doctor.experience", { years: d.yearsExperience })} · {d.consultationFeePaise === 0 ? t("common.free") : rupees(d.consultationFeePaise)}</p>
                  {d.offersOnline && <Badge tone="info">{t("mode.online")}</Badge>}
                </div>
                <LinkButton href={`/doctors/${d.id}`}>{t("clinic.book")}</LinkButton>
              </Card>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
