"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useT } from "@/lib/i18n";
import { homeFor } from "@/lib/session";
import type { User } from "@/lib/types";
import { Alert, Button, Card, SelectField, TextField } from "@/components/ui";
import { ResendCode } from "@/components/resend-code";

/** Doctors and clinic or hospital administrators register with email. Patients sign in with a mobile number instead. */
export default function RegisterPage() {
  const t = useT();
  const router = useRouter();
  const qc = useQueryClient();
  const [email, setEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useForm<{ fullName: string; email: string; password: string; role: "DOCTOR" | "CLINIC_ADMIN" | "HOSPITAL_ADMIN" }>({
    defaultValues: { role: "DOCTOR" },
    resolver: zodResolver(z.object({ fullName: z.string().trim().min(2, t("register.nameInvalid")).max(100), email: z.email(t("login.emailInvalid")), password: z.string().min(10, t("register.passwordShort")).max(128), role: z.enum(["DOCTOR", "CLINIC_ADMIN", "HOSPITAL_ADMIN"]) })),
  });
  const codeForm = useForm<{ code: string }>({ resolver: zodResolver(z.object({ code: z.string().regex(/^\d{6}$/, t("login.codeInvalid")) })) });
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(null); try { await fn(); } catch (e) { setError(friendlyError(e, t)); } finally { setBusy(false); } };

  return (
    <section className="mx-auto max-w-md">
      <h1 className="text-2xl font-semibold text-secondary">{t("register.title")}</h1>
      <p className="mt-1 text-sm text-muted">{t("register.intro")}</p>
      <Card className="mt-4">
        {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
        {!email ? (
          <form className="space-y-4" noValidate onSubmit={form.handleSubmit((v) => run(async () => { await post("/auth/register", v); setEmail(v.email); }))}>
            <SelectField label={t("register.role")} {...form.register("role")}>
              <option value="DOCTOR">{t("register.roleDoctor")}</option>
              <option value="CLINIC_ADMIN">{t("register.roleClinic")}</option>
              <option value="HOSPITAL_ADMIN">{t("register.roleHospital")}</option>
            </SelectField>
            <TextField label={t("register.fullName")} autoComplete="name" error={form.formState.errors.fullName?.message} {...form.register("fullName")} />
            <TextField label={t("login.email")} type="email" autoComplete="email" error={form.formState.errors.email?.message} {...form.register("email")} />
            <TextField label={t("login.password")} type="password" autoComplete="new-password" hint={t("register.passwordHint")} error={form.formState.errors.password?.message} {...form.register("password")} />
            <Button type="submit" loading={busy} className="w-full">{t("register.submit")}</Button>
          </form>
        ) : (
          <form className="space-y-4" noValidate onSubmit={codeForm.handleSubmit((v) => run(async () => {
            const r = await post<{ user: User; mfaEnrollmentRequired?: boolean }>("/auth/register/verify", { email, code: v.code });
            qc.setQueryData(["me"], r.user);
            const dest = homeFor(r.user.role);
            router.replace(r.mfaEnrollmentRequired ? `/account/security?next=${encodeURIComponent(dest)}` : dest);
          }))}>
            <TextField label={t("register.codeSentTo", { email })} inputMode="numeric" autoComplete="one-time-code" maxLength={6} error={codeForm.formState.errors.code?.message} {...codeForm.register("code")} />
            <Button type="submit" loading={busy} className="w-full">{t("login.verify")}</Button>
            {/* The form values are kept, so asking again re-sends to the same pending account without retyping anything. */}
            <ResendCode send={() => post("/auth/register", form.getValues())} onSent={() => { codeForm.reset(); setError(null); }} />
            <Button variant="ghost" className="w-full" onClick={() => { setEmail(null); setError(null); }}>{t("register.differentEmail")}</Button>
          </form>
        )}
      </Card>
    </section>
  );
}
