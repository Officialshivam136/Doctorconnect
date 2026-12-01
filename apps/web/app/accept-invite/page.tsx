"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useT } from "@/lib/i18n";
import { homeFor, useSession } from "@/lib/session";
import type { User } from "@/lib/types";
import { Alert, Button, Card, TextField } from "@/components/ui";

/** The invitation token arrives in the URL fragment, which browsers never send to any server. */
export default function AcceptInvitePage() {
  const t = useT();
  const router = useRouter();
  const qc = useQueryClient();
  const { user, loading } = useSession();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const m = /(?:^|[#&])token=([^&]+)/.exec(window.location.hash);
    setToken(m ? decodeURIComponent(m[1]!) : null);
    if (m) history.replaceState(null, "", window.location.pathname); // do not leave the credential in the address bar
  }, []);

  if (token === undefined || loading) return <p aria-busy="true" className="text-sm text-muted">{t("common.loading")}</p>;
  if (!token) return <Alert tone="warning">{t("invite.missing")}</Alert>;

  async function run(fn: () => Promise<void>) { setBusy(true); setError(null); try { await fn(); } catch (e) { setError(friendlyError(e, t)); } finally { setBusy(false); } }

  return (
    <section className="mx-auto max-w-md">
      <h1 className="text-2xl font-semibold text-secondary">{t("invite.title")}</h1>
      <Card className="mt-4">
        {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
        {user ? (
          <div className="space-y-3">
            <p className="text-sm">{t("invite.signedInAs", { name: user.fullName })}</p>
            <Button loading={busy} onClick={() => run(async () => { await post("/organizations/invites/accept", { token }); router.replace("/org"); })}>{t("invite.accept")}</Button>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => {
            // The account is created active; signing in is a separate, ordinary step.
            const created = await post<{ email: string }>("/organizations/invites/accept-new", { token, fullName: fullName.trim(), password });
            const r = await post<{ user: User; mfaEnrollmentRequired?: boolean }>("/auth/login", { email: created.email, password });
            qc.setQueryData(["me"], r.user);
            router.replace(r.mfaEnrollmentRequired ? `/account/security?next=${encodeURIComponent(homeFor(r.user.role))}` : homeFor(r.user.role));
          }); }}>
            <p className="text-sm text-muted">{t("invite.newAccount")}</p>
            <TextField label={t("register.fullName")} value={fullName} onChange={(e) => setFullName(e.target.value)} minLength={2} required autoComplete="name" />
            <TextField label={t("login.password")} type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={10} required autoComplete="new-password" hint={t("register.passwordHint")} />
            <Button type="submit" loading={busy} className="w-full">{t("invite.create")}</Button>
          </form>
        )}
      </Card>
    </section>
  );
}
