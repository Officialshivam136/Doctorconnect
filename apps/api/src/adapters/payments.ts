import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * Payment gateway port. Everything the application needs from a gateway, in integer paise.
 * The application never trusts a client's claim that a payment succeeded: it asks the gateway (fetchPayment).
 */
export type GatewayPaymentStatus = "created" | "authorized" | "captured" | "failed" | "refunded";
export type GatewayPayment = { id: string; orderId: string; amountPaise: number; currency: string; status: GatewayPaymentStatus };
export type GatewayRefundStatus = "pending" | "processed" | "failed";
export type GatewayRefund = { id: string; paymentId: string; amountPaise: number; status: GatewayRefundStatus; receipt: string | null };

/** `retryable` is true for network errors, timeouts, 429 and 5xx; false for requests the gateway rejected. */
export class GatewayError extends Error {
  constructor(message: string, public readonly retryable: boolean, public readonly status?: number) {
    super(message);
    this.name = "GatewayError";
  }
}

export interface PaymentGateway {
  readonly name: "RAZORPAY" | "MOCK";
  /** Public key id the browser/app SDK needs to open checkout. Never the secret. */
  readonly publicKeyId: string;
  createOrder(o: { amountPaise: number; currency: string; receipt: string; notes: Record<string, string> }): Promise<{ orderId: string }>;
  fetchPayment(paymentId: string): Promise<GatewayPayment>;
  capturePayment(paymentId: string, amountPaise: number, currency: string): Promise<GatewayPayment>;
  createRefund(o: { paymentId: string; amountPaise: number; receipt: string; notes: Record<string, string> }): Promise<GatewayRefund>;
  listRefunds(paymentId: string): Promise<GatewayRefund[]>;
  /** Checks the signature the checkout SDK returns to the browser: HMAC-SHA256(orderId|paymentId, keySecret). */
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string): boolean;
  /** Checks X-Razorpay-Signature over the RAW request body with the webhook secret. */
  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean;
}

const hmacHex = (secret: string, data: string | Buffer) => createHmac("sha256", secret).update(data).digest("hex");
/** Constant-time comparison of two hex digests (and false, never a throw, for malformed input). */
export function safeEqualHex(expected: string, given: string): boolean {
  if (!/^[0-9a-f]+$/i.test(given) || given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(given, "hex"));
}

// ───────────── Razorpay ─────────────
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/**
 * Razorpay REST adapter. Auth is HTTP Basic (key id : key secret) sent in a header.
 * UNVERIFIED against a live Razorpay account: request/response shapes follow Razorpay's public API documentation
 * (orders, payments, capture, refunds) and are exercised only against a fake HTTP layer. Run a test-mode
 * end-to-end payment, capture, refund and webhook before launch.
 */
export class RazorpayGateway implements PaymentGateway {
  readonly name = "RAZORPAY" as const;
  constructor(private o: { keyId: string; keySecret: string; webhookSecret: string; baseUrl?: string; timeoutMs?: number; fetch?: FetchLike }) {}
  get publicKeyId() { return this.o.keyId; }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const doFetch: FetchLike = this.o.fetch ?? ((u, i) => fetch(u, i));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 10_000);
    let res;
    try {
      res = await doFetch(`${this.o.baseUrl ?? "https://api.razorpay.com"}${path}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Basic ${Buffer.from(`${this.o.keyId}:${this.o.keySecret}`).toString("base64")}` },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: ctl.signal,
      });
    } catch {
      // Timeouts and network failures are ambiguous: the gateway may or may not have acted. Callers must reconcile.
      throw new GatewayError("Payment gateway unreachable or timed out", true);
    } finally { clearTimeout(timer); }
    const text = await res.text();
    if (!res.ok) {
      let detail = "";
      try { detail = String((JSON.parse(text) as { error?: { description?: string } }).error?.description ?? "").slice(0, 200); } catch { /* not JSON */ }
      throw new GatewayError(`Payment gateway rejected the request (HTTP ${res.status})${detail ? `: ${detail}` : ""}`, res.status === 429 || res.status >= 500, res.status);
    }
    try { return JSON.parse(text) as T; } catch { throw new GatewayError("Payment gateway returned an unreadable response", true, res.status); }
  }

  private payment = (p: { id: string; order_id: string; amount: number; currency: string; status: string }): GatewayPayment =>
    ({ id: p.id, orderId: p.order_id, amountPaise: p.amount, currency: p.currency, status: (["created", "authorized", "captured", "failed", "refunded"].includes(p.status) ? p.status : "created") as GatewayPaymentStatus });
  private refund = (r: { id: string; payment_id: string; amount: number; status: string; receipt?: string | null }): GatewayRefund =>
    ({ id: r.id, paymentId: r.payment_id, amountPaise: r.amount, status: r.status === "processed" ? "processed" : r.status === "failed" ? "failed" : "pending", receipt: r.receipt ?? null });

  async createOrder(o: { amountPaise: number; currency: string; receipt: string; notes: Record<string, string> }) {
    const r = await this.call<{ id: string }>("POST", "/v1/orders", { amount: o.amountPaise, currency: o.currency, receipt: o.receipt, notes: o.notes });
    return { orderId: r.id };
  }
  async fetchPayment(id: string) {
    return this.payment(await this.call("GET", `/v1/payments/${encodeURIComponent(id)}`));
  }
  async capturePayment(id: string, amountPaise: number, currency: string) {
    return this.payment(await this.call("POST", `/v1/payments/${encodeURIComponent(id)}/capture`, { amount: amountPaise, currency }));
  }
  async createRefund(o: { paymentId: string; amountPaise: number; receipt: string; notes: Record<string, string> }) {
    return this.refund(await this.call("POST", `/v1/payments/${encodeURIComponent(o.paymentId)}/refund`, { amount: o.amountPaise, receipt: o.receipt, notes: o.notes }));
  }
  async listRefunds(paymentId: string) {
    const r = await this.call<{ items: Parameters<RazorpayGateway["refund"]>[0][] }>("GET", `/v1/payments/${encodeURIComponent(paymentId)}/refunds?count=100`);
    return r.items.map(this.refund);
  }
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string) {
    return safeEqualHex(hmacHex(this.o.keySecret, `${orderId}|${paymentId}`), signature);
  }
  verifyWebhookSignature(rawBody: Buffer, signature: string) {
    return safeEqualHex(hmacHex(this.o.webhookSecret, rawBody), signature);
  }
}

// ───────────── Mock (development and tests only; refused in production by loadConfig) ─────────────
/**
 * A faithful in-memory gateway used in development and tests. It signs exactly like Razorpay, only reports a payment
 * as captured after `pay()` is called (the test's stand-in for the customer completing checkout), and can simulate
 * the awkward cases: lost responses, rejections and outages.
 */
export class MockGateway implements PaymentGateway {
  readonly name = "MOCK" as const;
  readonly publicKeyId = "mock_key_id";
  readonly keySecret = "mock-checkout-secret-for-tests-only-0123456789";
  readonly webhookSecret = "mock-webhook-secret-for-tests-only-0123456789";
  readonly orders = new Map<string, { amountPaise: number; currency: string; receipt: string }>();
  readonly payments = new Map<string, GatewayPayment>();
  readonly refunds = new Map<string, GatewayRefund>();
  /** Counters tests assert on (e.g. "exactly one refund call"). */
  readonly calls = { createOrder: 0, createRefund: 0, capture: 0, fetchPayment: 0 };
  /** Failure injection. */
  failNext: { op: "createOrder" | "fetchPayment" | "capturePayment" | "createRefund" | "listRefunds"; kind: "outage" | "reject" | "lostResponse" }[] = [];
  /** Artificial latency for refund and order calls, so concurrent workers genuinely overlap in tests. */
  delayMs = 0;
  /** createRefund calls per gateway payment id (the real number of attempts to move money). */
  readonly refundCallsFor = new Map<string, number>();
  /** Whether a "captured" payment arrives only after an explicit capture call (Razorpay manual-capture accounts). */
  manualCapture = false;

  private inject(op: (typeof this.failNext)[number]["op"]) {
    const i = this.failNext.findIndex((f) => f.op === op);
    if (i < 0) return null;
    return this.failNext.splice(i, 1)[0]!.kind;
  }
  private maybeFail(op: (typeof this.failNext)[number]["op"]) {
    const k = this.inject(op);
    if (k === "outage") throw new GatewayError("Payment gateway unreachable or timed out", true);
    if (k === "reject") throw new GatewayError("Payment gateway rejected the request (HTTP 400): rejected by test", false, 400);
    return k;
  }

  async createOrder(o: { amountPaise: number; currency: string; receipt: string; notes: Record<string, string> }) {
    this.calls.createOrder++;
    this.maybeFail("createOrder");
    const orderId = `order_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    this.orders.set(orderId, { amountPaise: o.amountPaise, currency: o.currency, receipt: o.receipt });
    return { orderId };
  }
  /** Test helper: the customer pays an order. Returns the payment as the gateway now sees it. */
  pay(orderId: string, o: { status?: GatewayPaymentStatus; amountPaise?: number } = {}): GatewayPayment {
    const order = this.orders.get(orderId);
    if (!order) throw new Error("unknown order");
    const p: GatewayPayment = {
      id: `pay_${randomUUID().replace(/-/g, "").slice(0, 14)}`, orderId, amountPaise: o.amountPaise ?? order.amountPaise, currency: order.currency,
      status: o.status ?? (this.manualCapture ? "authorized" : "captured"),
    };
    this.payments.set(p.id, p);
    return p;
  }
  /** Test helper: what the browser SDK would hand back after a successful payment. */
  checkoutSignature(orderId: string, paymentId: string) { return hmacHex(this.keySecret, `${orderId}|${paymentId}`); }
  /** Test helper: a correctly signed webhook delivery. */
  signWebhook(rawBody: string | Buffer) { return hmacHex(this.webhookSecret, rawBody); }

  async fetchPayment(id: string) {
    this.calls.fetchPayment++;
    this.maybeFail("fetchPayment");
    const p = this.payments.get(id);
    if (!p) throw new GatewayError("Payment gateway rejected the request (HTTP 400): payment not found", false, 400);
    return { ...p };
  }
  async capturePayment(id: string, amountPaise: number, currency: string) {
    this.calls.capture++;
    this.maybeFail("capturePayment");
    const p = this.payments.get(id);
    if (!p) throw new GatewayError("Payment gateway rejected the request (HTTP 400): payment not found", false, 400);
    if (p.amountPaise !== amountPaise || p.currency !== currency) throw new GatewayError("Payment gateway rejected the request (HTTP 400): amount mismatch", false, 400);
    if (p.status === "authorized") p.status = "captured";
    return { ...p };
  }
  async createRefund(o: { paymentId: string; amountPaise: number; receipt: string; notes: Record<string, string> }) {
    this.calls.createRefund++;
    this.refundCallsFor.set(o.paymentId, (this.refundCallsFor.get(o.paymentId) ?? 0) + 1);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const k = this.maybeFail("createRefund");
    const p = this.payments.get(o.paymentId);
    if (!p || (p.status !== "captured" && p.status !== "refunded")) throw new GatewayError("Payment gateway rejected the request (HTTP 400): payment is not captured", false, 400);
    const already = [...this.refunds.values()].filter((r) => r.paymentId === o.paymentId && r.status !== "failed").reduce((n, r) => n + r.amountPaise, 0);
    if (already + o.amountPaise > p.amountPaise) throw new GatewayError("Payment gateway rejected the request (HTTP 400): refund amount exceeds the captured amount", false, 400);
    const r: GatewayRefund = { id: `rfnd_${randomUUID().replace(/-/g, "").slice(0, 14)}`, paymentId: o.paymentId, amountPaise: o.amountPaise, status: "processed", receipt: o.receipt };
    this.refunds.set(r.id, r);
    if (already + o.amountPaise === p.amountPaise) p.status = "refunded";
    // The refund exists at the gateway, but the caller never hears back: the ambiguous case a retry must not duplicate.
    if (k === "lostResponse") throw new GatewayError("Payment gateway unreachable or timed out", true);
    return { ...r };
  }
  async listRefunds(paymentId: string) {
    this.maybeFail("listRefunds");
    return [...this.refunds.values()].filter((r) => r.paymentId === paymentId).map((r) => ({ ...r }));
  }
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string) {
    return safeEqualHex(hmacHex(this.keySecret, `${orderId}|${paymentId}`), signature);
  }
  verifyWebhookSignature(rawBody: Buffer, signature: string) {
    return safeEqualHex(hmacHex(this.webhookSecret, rawBody), signature);
  }
}
