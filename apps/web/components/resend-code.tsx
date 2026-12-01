"use client";
import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n";
import { Button, useToast } from "@/components/ui";
import { friendlyError } from "@/lib/errors";

const COOLDOWN_SECONDS = 30;

/**
 * "Send a new code" for every screen that asks for a one-time code. A code lasts five minutes and only allows a few wrong
 * tries, so a person who runs out of either needs a way forward that does not mean starting the whole flow again.
 * The short wait stops a double click from sending two messages.
 */
export function ResendCode({ send, onSent }: { send: () => Promise<unknown>; onSent?: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);
  async function go() {
    setBusy(true);
    try { await send(); setWait(COOLDOWN_SECONDS); onSent?.(); toast(t("code.resent")); }
    catch (e) { toast(friendlyError(e, t), "danger"); }
    finally { setBusy(false); }
  }
  return (
    <Button variant="ghost" className="w-full" loading={busy} disabled={wait > 0} onClick={go}>
      {wait > 0 ? t("code.resendIn", { n: wait }) : t("code.resend")}
    </Button>
  );
}
