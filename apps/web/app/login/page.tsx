"use client";
import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useT } from "@/lib/i18n";
import { homeFor, safeNext } from "@/lib/session";
import type { User } from "@/lib/types";
import { Alert, Button, Card, Tabs, TextField } from "@/components/ui";
import { ResendCode } from "@/components/resend-code";
import { DemoSignIn } from "@/components/demo-signin";

type SessionResult = { user: User; mfaEnrollmentRequired?: boolean } | { mfaRequired: true; mfaToken: string };

function LoginInner() {
  const t = useT();
  const router = useRouter();
  const qc = useQueryClient();
  const next = useSearchParams().get("next");
  const [tab, setTab] = useState<"patient" | "staff">("patient");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(friendlyError(e, t)); } finally { setBusy(false); }
  }
  /** Common tail of every sign-in path. Privileged roles that have not set up a second factor go to set it up first. */
  function finish(r: { user: User; mfaEnrollmentRequired?: boolean }) {
    qc.setQueryData(["me"], r.user);
    const dest = safeNext(next, homeFor(r.user.role));
    router.replace(r.mfaEnrollmentRequired ? `/account/security?next=${encodeURIComponent(dest)}` : dest);
  }

  return (
    <section className="mx-auto max-w-md">
      <h1 className="text-2xl font-semibold text-secondary">{t("login.title")}</h1>
      <div className="mt-4"><Tabs label={t("login.title")} value={tab} onChange={(v) => { setTab(v); setError(null); }} tabs={[{ id: "patient", label: t("login.tabPatient") }, { id: "staff", label: t("login.tabStaff") }]} /></div>
      <Card className="mt-4">
        {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
        {tab === "patient" ? <PatientLogin run={run} busy={busy} onDone={finish} /> : <StaffLogin run={run} busy={busy} onDone={finish} />}
      </Card>
      <DemoSignIn run={run} busy={busy} onDone={finish} />
    </section>
  );
}

type Shared = { run: (fn: () => Promise<void>) => Promise<void>; busy: boolean; onDone: (r: { user: User; mfaEnrollmentRequired?: boolean }) => void };

function PatientLogin({ run, busy, onDone }: Shared) {
  const t = useT();
  const [phone, setPhone] = useState<string | null>(null);
  const phoneForm = useForm<{ phone: string }>({ resolver: zodResolver(z.object({ phone: z.string().regex(/^(\+91|91)?[6-9]\d{9}$/, t("login.phoneInvalid")) })) });
  const codeForm = useForm<{ code: string; fullName?: string }>({ resolver: zodResolver(z.object({ code: z.string().regex(/^\d{6}$/, t("login.codeInvalid")), fullName: z.string().trim().min(2).max(100).optional().or(z.literal("")) })) });

  if (!phone) {
    return (
      <form className="space-y-4" noValidate onSubmit={phoneForm.handleSubmit((v) => run(async () => { await post("/auth/otp/request", { phone: v.phone }); setPhone(v.phone); }))}>
        <p className="text-sm text-muted">{t("login.otpIntro")}</p>
        <TextField label={t("login.mobile")} inputMode="tel" autoComplete="tel" placeholder="98XXXXXXXX" error={phoneForm.formState.errors.phone?.message} {...phoneForm.register("phone")} />
        <Button type="submit" loading={busy} className="w-full">{t("login.sendCode")}</Button>
      </form>
    );
  }
  return (
    <form className="space-y-4" noValidate onSubmit={codeForm.handleSubmit((v) => run(async () => onDone(await post<{ user: User }>("/auth/otp/verify", { phone, code: v.code, ...(v.fullName ? { fullName: v.fullName } : {}) }))))}>
      <TextField label={t("login.codeSentTo", { phone })} inputMode="numeric" autoComplete="one-time-code" maxLength={6} error={codeForm.formState.errors.code?.message} {...codeForm.register("code")} />
      <TextField label={t("login.nameFirstTime")} autoComplete="name" hint={t("login.nameHint")} {...codeForm.register("fullName")} />
      <Button type="submit" loading={busy} className="w-full">{t("login.verify")}</Button>
      <ResendCode send={() => post("/auth/otp/request", { phone })} onSent={() => codeForm.resetField("code")} />
      <Button variant="ghost" className="w-full" onClick={() => setPhone(null)}>{t("login.differentNumber")}</Button>
    </form>
  );
}

function StaffLogin({ run, busy, onDone }: Shared) {
  const t = useT();
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const form = useForm<{ email: string; password: string }>({ resolver: zodResolver(z.object({ email: z.email(t("login.emailInvalid")), password: z.string().min(1, t("login.passwordRequired")) })) });
  const mfaForm = useForm<{ code: string }>({ resolver: zodResolver(z.object({ code: z.string().min(6, t("login.mfaInvalid")).max(11) })) });

  if (mfaToken) {
    return (
      <form className="space-y-4" noValidate onSubmit={mfaForm.handleSubmit((v) => run(async () => onDone(await post<{ user: User }>("/auth/mfa/verify", { mfaToken, code: v.code.trim() }))))}>
        <p className="text-sm text-muted">{t("login.mfaIntro")}</p>
        <TextField label={t("login.mfaCode")} autoComplete="one-time-code" inputMode="text" error={mfaForm.formState.errors.code?.message} {...mfaForm.register("code")} />
        <Button type="submit" loading={busy} className="w-full">{t("login.verify")}</Button>
      </form>
    );
  }
  return (
    <form className="space-y-4" noValidate onSubmit={form.handleSubmit((v) => run(async () => {
      const r = await post<SessionResult>("/auth/login", v);
      if ("mfaRequired" in r) setMfaToken(r.mfaToken); else onDone(r);
    }))}>
      <TextField label={t("login.email")} type="email" autoComplete="username" error={form.formState.errors.email?.message} {...form.register("email")} />
      <TextField label={t("login.password")} type="password" autoComplete="current-password" error={form.formState.errors.password?.message} {...form.register("password")} />
      <Button type="submit" loading={busy} className="w-full">{t("login.signIn")}</Button>
      <p className="flex justify-between text-sm"><Link className="text-primary underline" href="/forgot">{t("login.forgot")}</Link><Link className="text-primary underline" href="/register">{t("login.createAccount")}</Link></p>
    </form>
  );
}

export default function LoginPage() {
  return <Suspense><LoginInner /></Suspense>;
}
