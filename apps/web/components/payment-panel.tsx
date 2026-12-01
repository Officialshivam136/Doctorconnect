"use client";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, post } from "@/lib/api";
import { friendlyError } from "@/lib/errors";
import { mmss, rupees, secondsUntil } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { PaymentOrder, PaymentView } from "@/lib/types";
import { Alert, Button } from "@/components/ui";

type CheckoutResult = { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };
declare global { interface Window { Razorpay?: new (o: Record<string, unknown>) => { open(): void; on(ev: string, cb: (r: unknown) => void): void } } }

let scriptPromise: Promise<void> | null = null;
/** Loads Razorpay's checkout script on demand (never on pages that do not take payment). If a CSP is added it must allow this origin. */
function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { scriptPromise = null; reject(new Error("checkout script failed")); };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

/**
 * Takes the patient from "pay now" to a confirmed booking. The browser only ever relays what the checkout gives it;
 * the server decides whether the payment is real. If confirmation is not instant (the gateway can take a moment), the
 * panel keeps asking the server until the booking changes state.
 */
export function PaymentPanel({ appointmentId, amountPaise, holdExpiresAt, onChanged }: { appointmentId: string; amountPaise: number; holdExpiresAt?: string; onChanged: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [state, setState] = useState<"idle" | "working" | "waiting">("idle");
  const [error, setError] = useState<string | null>(null);
  const [left, setLeft] = useState(holdExpiresAt ? secondsUntil(holdExpiresAt) : null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!holdExpiresAt) return;
    const id = setInterval(() => setLeft(secondsUntil(holdExpiresAt)), 1000);
    return () => clearInterval(id);
  }, [holdExpiresAt]);
  useEffect(() => () => { if (poll.current) clearInterval(poll.current); }, []);

  async function verify(r: { orderId: string; paymentId: string; signature: string }) {
    const v = await post<PaymentView & { result: string }>("/payments/verify", r);
    if (v.result === "APPLIED") { onChanged(); void qc.invalidateQueries({ queryKey: ["appointment", appointmentId] }); return; }
    if (v.result === "FAILED") throw new Error("payment failed");
    setState("waiting"); // paid but not yet confirmed by the gateway: the server will settle it; keep checking
    let tries = 0;
    poll.current = setInterval(async () => {
      tries++;
      try {
        const s = await api<PaymentView>(`/payments/appointments/${appointmentId}`);
        if (s.appointmentStatus !== "PENDING_PAYMENT" || tries > 30) { clearInterval(poll.current!); setState("idle"); onChanged(); }
      } catch { /* keep trying */ }
    }, 2000);
  }

  async function pay() {
    setState("working"); setError(null);
    try {
      const order = await post<PaymentOrder>("/payments/orders", { appointmentId });
      if (order.provider === "MOCK") {
        // Development gateway: no checkout page exists, so the server plays the customer. Confirmation still goes through /payments/verify.
        await verify(await post("/payments/dev/simulate", { orderId: order.orderId }));
      } else {
        await loadCheckout();
        await new Promise<void>((resolve, reject) => {
          const rz = new window.Razorpay!({
            key: order.keyId, order_id: order.orderId, amount: order.amountPaise, currency: order.currency, name: "DoctorConnect",
            handler: (r: CheckoutResult) => { verify({ orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature }).then(resolve, reject); },
            modal: { ondismiss: () => reject(new Error("dismissed")) },
          });
          rz.on("payment.failed", () => reject(new Error("payment failed")));
          rz.open();
        });
      }
      if (state !== "waiting") setState("idle");
    } catch (e) {
      setState("idle");
      const msg = e instanceof Error ? e.message : "";
      setError(msg === "dismissed" ? t("pay.dismissed") : msg === "payment failed" ? t("pay.failed") : friendlyError(e, t));
    }
  }

  const expired = left === 0;
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
      <p className="font-medium text-ink">{t("pay.due", { amount: rupees(amountPaise) })}</p>
      {left !== null && <p role="timer" aria-live="off" className="mt-1 text-sm text-muted">{expired ? t("pay.holdExpired") : t("pay.holdLeft", { time: mmss(left) })}</p>}
      {error && <Alert tone="danger" className="mt-3">{error}</Alert>}
      {state === "waiting" && <Alert tone="info" className="mt-3">{t("pay.waiting")}</Alert>}
      <Button className="mt-3" onClick={pay} loading={state === "working"} disabled={expired || state === "waiting"}>{t("pay.payNow", { amount: rupees(amountPaise) })}</Button>
      <p className="mt-2 text-xs text-muted">{t("pay.secureNote")}</p>
    </div>
  );
}
