"use client";
import { useState } from "react";
import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { patch } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { RequireAuth, homeFor, useSession, useSignOut } from "@/lib/session";
import type { User } from "@/lib/types";
import { Alert, Button, Card, LinkButton, PageTitle, SelectField, TextField, useToast } from "@/components/ui";

function AccountInner() {
  const { t, locale, setLocale } = useI18n();
  const { user } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const signOut = useSignOut();
  const [name, setName] = useState(user?.fullName ?? "");
  const save = useMutation({
    mutationFn: (v: { fullName?: string; locale?: "en" | "hi" }) => patch<User>("/users/me", v),
    onSuccess: (u) => { qc.setQueryData(["me"], u); toast(t("account.saved")); },
  });
  if (!user) return null;
  return (
    <section className="max-w-xl">
      <PageTitle sub={user.phone ?? user.email ?? undefined}>{t("account.title")}</PageTitle>
      <Card>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ fullName: name.trim() }); }}>
          <TextField label={t("account.name")} value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={100} required />
          <SelectField label={t("account.language")} value={locale} onChange={(e) => { const l = e.target.value as "en" | "hi"; setLocale(l); save.mutate({ locale: l }); }}>
            <option value="en">English</option>
            <option value="hi">हिन्दी</option>
          </SelectField>
          {save.error && <Alert tone="danger">{friendlyError(save.error, t)}</Alert>}
          <Button type="submit" loading={save.isPending} disabled={name.trim().length < 2 || name.trim() === user.fullName}>{t("common.save")}</Button>
        </form>
      </Card>
      <Card className="mt-4">
        <h2 className="font-semibold text-secondary">{t("account.security")}</h2>
        <p className="mt-1 text-sm text-muted">{t("account.securityHint")}</p>
        <div className="mt-3"><Link className="text-primary underline" href="/account/security">{t("account.securityLink")}</Link></div>
      </Card>
      <div className="mt-4 flex gap-3">
        <LinkButton href={homeFor(user.role)} variant="secondary">{t("common.goToMyArea")}</LinkButton>
        <Button variant="ghost" onClick={signOut}>{t("nav.signOut")}</Button>
      </div>
    </section>
  );
}
export default function AccountPage() { return <RequireAuth><AccountInner /></RequireAuth>; }
