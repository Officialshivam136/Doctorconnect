"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import QRCode from "qrcode";
import { ApiRequestError, post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { useT } from "@/lib/i18n";
import { RequireAuth, safeNext } from "@/lib/session";
import { Alert, Button, Card, CheckField, PageTitle, TextField } from "@/components/ui";

type Enroll = { secret: string; otpauthUrl: string };

function SecurityInner() {
  const t = useT();
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"), "/account");
  const [enroll, setEnroll] = useState<Enroll | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [already, setAlready] = useState(false);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function begin() {
    setBusy(true); setError(null);
    try {
      const e = await post<Enroll>("/auth/mfa/enroll", {});
      setEnroll(e);
      setQr(await QRCode.toDataURL(e.otpauthUrl, { margin: 1, width: 192 }));
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 400) setAlready(true); else setError(friendlyError(err, t));
    } finally { setBusy(false); }
  }
  useEffect(() => { void begin(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  async function confirm() {
    setBusy(true); setError(null);
    try { setCodes((await post<{ recoveryCodes: string[] }>("/auth/mfa/confirm", { code: code.trim() })).recoveryCodes); }
    catch (err) { setError(friendlyError(err, t)); } finally { setBusy(false); }
  }
  async function regenerate() {
    setBusy(true); setError(null);
    try { setCodes((await post<{ recoveryCodes: string[] }>("/auth/mfa/recovery-codes", {})).recoveryCodes); setAlready(false); }
    catch (err) { setError(friendlyError(err, t)); } finally { setBusy(false); }
  }

  return (
    <section className="max-w-xl">
      <PageTitle>{t("mfa.title")}</PageTitle>
      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}

      {codes ? (
        <Card>
          <h2 className="font-semibold text-secondary">{t("mfa.recoveryTitle")}</h2>
          <p className="mt-1 text-sm text-muted">{t("mfa.recoveryHint")}</p>
          <ul className="mt-3 grid grid-cols-2 gap-2 font-mono text-sm" aria-label={t("mfa.recoveryTitle")}>{codes.map((c) => <li key={c} className="rounded border border-line bg-bg px-2 py-1">{c}</li>)}</ul>
          <CheckField className="mt-4" label={t("mfa.savedThem")} checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          <Button className="mt-3" disabled={!saved} onClick={() => router.replace(next)}>{t("common.continue")}</Button>
        </Card>
      ) : already ? (
        <Card>
          <Alert tone="success">{t("mfa.alreadyOn")}</Alert>
          <p className="mt-3 text-sm text-muted">{t("mfa.regenHint")}</p>
          <Button className="mt-3" variant="secondary" loading={busy} onClick={regenerate}>{t("mfa.regenerate")}</Button>
        </Card>
      ) : enroll ? (
        <Card>
          <ol className="list-decimal space-y-3 pl-5 text-sm">
            <li>{t("mfa.step1")}</li>
            <li>
              {t("mfa.step2")}
              {qr && <img src={qr} alt={t("mfa.qrAlt")} width={192} height={192} className="mt-2 rounded border border-line" />}
              <p className="mt-2 text-xs text-muted">{t("mfa.manual")} <code className="break-all rounded bg-bg px-1">{enroll.secret}</code></p>
            </li>
            <li>{t("mfa.step3")}</li>
          </ol>
          <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
            <TextField label={t("mfa.code")} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} />
            <Button type="submit" loading={busy} disabled={!/^\d{6}$/.test(code.trim())}>{t("mfa.enable")}</Button>
          </form>
        </Card>
      ) : <p aria-busy="true" className="text-sm text-muted">{t("common.loading")}</p>}
    </section>
  );
}
export default function SecurityPage() { return <RequireAuth><Suspense><SecurityInner /></Suspense></RequireAuth>; }
