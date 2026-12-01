"use client";
import { post } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useMeta } from "@/lib/meta";
import type { User } from "@/lib/types";
import { Button, Card } from "@/components/ui";

type Done = (r: { user: User; mfaEnrollmentRequired?: boolean }) => void;

/** One-click sign-in to each sample account, on the sign-in page of a public demo only. */
export function DemoSignIn({ run, busy, onDone }: { run: (fn: () => Promise<void>) => Promise<void>; busy: boolean; onDone: Done }) {
  const { t } = useI18n();
  const meta = useMeta();
  if (!meta.demo) return null;
  return (
    <Card className="mt-4 border-amber-300 bg-amber-50">
      <h2 className="font-semibold text-secondary">{t("demo.title")}</h2>
      <p className="mt-1 text-sm text-amber-900">{t("demo.hint")}</p>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {meta.accounts.map((a) => (
          <li key={a.email}>
            <Button variant="secondary" className="w-full" disabled={busy} onClick={() => run(async () => onDone(await post<{ user: User }>("/auth/login", { email: a.email, password: meta.password })))}>
              {t("demo.signInAs", { role: a.label })}
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
