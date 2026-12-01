"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useT } from "@/lib/i18n";
import { Alert, Button, Card, TextField } from "@/components/ui";
import { ResendCode } from "@/components/resend-code";

export default function ForgotPage() {
  const t = useT();
  const router = useRouter();
  const [email, setEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const askForm = useForm<{ email: string }>({ resolver: zodResolver(z.object({ email: z.email(t("login.emailInvalid")) })) });
  const resetForm = useForm<{ code: string; newPassword: string }>({ resolver: zodResolver(z.object({ code: z.string().regex(/^\d{6}$/, t("login.codeInvalid")), newPassword: z.string().min(10, t("register.passwordShort")).max(128) })) });
  const run = async (fn: () => Promise<void>) => { setBusy(true); setError(null); try { await fn(); } catch (e) { setError(friendlyError(e, t)); } finally { setBusy(false); } };

  return (
    <section className="mx-auto max-w-md">
      <h1 className="text-2xl font-semibold text-secondary">{t("forgot.title")}</h1>
      <Card className="mt-4">
        {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
        {!email ? (
          <form className="space-y-4" noValidate onSubmit={askForm.handleSubmit((v) => run(async () => { await post("/auth/password/forgot", { email: v.email }); setEmail(v.email); }))}>
            <p className="text-sm text-muted">{t("forgot.intro")}</p>
            <TextField label={t("login.email")} type="email" autoComplete="email" error={askForm.formState.errors.email?.message} {...askForm.register("email")} />
            <Button type="submit" loading={busy} className="w-full">{t("login.sendCode")}</Button>
          </form>
        ) : (
          <form className="space-y-4" noValidate onSubmit={resetForm.handleSubmit((v) => run(async () => { await post("/auth/password/reset", { email, ...v }); router.replace("/login"); }))}>
            <Alert tone="info">{t("forgot.sent")}</Alert>
            <TextField label={t("forgot.code")} inputMode="numeric" autoComplete="one-time-code" maxLength={6} error={resetForm.formState.errors.code?.message} {...resetForm.register("code")} />
            <TextField label={t("forgot.newPassword")} type="password" autoComplete="new-password" hint={t("register.passwordHint")} error={resetForm.formState.errors.newPassword?.message} {...resetForm.register("newPassword")} />
            <Button type="submit" loading={busy} className="w-full">{t("forgot.reset")}</Button>
            <ResendCode send={() => post("/auth/password/forgot", { email })} onSent={() => { resetForm.resetField("code"); setError(null); }} />
          </form>
        )}
      </Card>
    </section>
  );
}
