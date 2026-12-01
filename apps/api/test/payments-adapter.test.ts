import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { GatewayError, MockGateway, RazorpayGateway } from "../src/adapters/payments.js";
import { sanitizeWebhook } from "../src/modules/payments/payments.service.js";

type Call = { url: string; init: { method: string; headers: Record<string, string>; body?: string } };
function fakeFetch(responses: { status: number; body: unknown | string }[] | (() => never)) {
  const calls: Call[] = [];
  const f = vi.fn(async (url: string, init: Call["init"]) => {
    calls.push({ url, init });
    if (typeof responses === "function") responses();
    const r = (responses as { status: number; body: unknown }[]).shift()!;
    const text = typeof r.body === "string" ? r.body : JSON.stringify(r.body);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => text };
  });
  return { f, calls };
}
const gw = (fetch: never) => new RazorpayGateway({ keyId: "rzp_test_abc", keySecret: "key-secret-xyz", webhookSecret: "hook-secret-123", fetch });
const hmac = (secret: string, data: string | Buffer) => createHmac("sha256", secret).update(data).digest("hex");

describe("RazorpayGateway (against a fake HTTP layer; never run against the live API)", () => {
  it("creates an order in integer paise with Basic auth in a header", async () => {
    const { f, calls } = fakeFetch([{ status: 200, body: { id: "order_1" } }]);
    const r = await gw(f as never).createOrder({ amountPaise: 50000, currency: "INR", receipt: "appt-1", notes: { appointmentId: "a" } });
    expect(r).toEqual({ orderId: "order_1" });
    expect(calls[0]!.url).toBe("https://api.razorpay.com/v1/orders");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.headers.Authorization).toBe(`Basic ${Buffer.from("rzp_test_abc:key-secret-xyz").toString("base64")}`);
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({ amount: 50000, currency: "INR", receipt: "appt-1", notes: { appointmentId: "a" } });
    expect(calls[0]!.url).not.toContain("key-secret");
  });

  it("maps a payment and its status, and ignores unknown statuses safely", async () => {
    const { f } = fakeFetch([{ status: 200, body: { id: "pay_1", order_id: "order_1", amount: 50000, currency: "INR", status: "captured" } }, { status: 200, body: { id: "pay_2", order_id: "o", amount: 1, currency: "INR", status: "something_new" } }]);
    const g = gw(f as never);
    expect(await g.fetchPayment("pay_1")).toEqual({ id: "pay_1", orderId: "order_1", amountPaise: 50000, currency: "INR", status: "captured" });
    expect((await g.fetchPayment("pay_2")).status).toBe("created"); // never mistaken for captured
  });

  it("creates a refund carrying our refund id as the receipt, and lists refunds by receipt", async () => {
    const { f, calls } = fakeFetch([
      { status: 200, body: { id: "rfnd_1", payment_id: "pay_1", amount: 25000, status: "processed", receipt: "refund-uuid" } },
      { status: 200, body: { items: [{ id: "rfnd_1", payment_id: "pay_1", amount: 25000, status: "pending", receipt: "refund-uuid" }, { id: "rfnd_0", payment_id: "pay_1", amount: 1, status: "failed" }] } },
    ]);
    const g = gw(f as never);
    const r = await g.createRefund({ paymentId: "pay_1", amountPaise: 25000, receipt: "refund-uuid", notes: { refundId: "refund-uuid" } });
    expect(r).toMatchObject({ id: "rfnd_1", status: "processed", receipt: "refund-uuid", amountPaise: 25000 });
    expect(calls[0]!.url).toBe("https://api.razorpay.com/v1/payments/pay_1/refund");
    expect(JSON.parse(calls[0]!.init.body!)).toMatchObject({ amount: 25000, receipt: "refund-uuid" });
    const list = await g.listRefunds("pay_1");
    expect(list.map((x) => [x.id, x.status, x.receipt])).toEqual([["rfnd_1", "pending", "refund-uuid"], ["rfnd_0", "failed", null]]);
  });

  it("classifies failures: rejections are final, outages and 5xx/429 are retryable, and secrets never appear", async () => {
    const reject = fakeFetch([{ status: 400, body: { error: { description: "The amount exceeds the captured amount" } } }]);
    const e1 = await gw(reject.f as never).createRefund({ paymentId: "p", amountPaise: 1, receipt: "r", notes: {} }).catch((e) => e);
    expect(e1).toBeInstanceOf(GatewayError);
    expect(e1.retryable).toBe(false);
    expect(e1.message).toContain("exceeds the captured amount");

    for (const status of [429, 500, 502, 503]) {
      const e = await gw(fakeFetch([{ status, body: "boom" }]).f as never).fetchPayment("p").catch((x) => x);
      expect(e.retryable, `HTTP ${status}`).toBe(true);
    }
    const net = await gw(fakeFetch(() => { throw new Error("ECONNRESET to key-secret-xyz"); }).f as never).fetchPayment("p").catch((x) => x);
    expect(net.retryable).toBe(true);
    expect(net.message).not.toMatch(/key-secret|ECONNRESET/);
    const junk = await gw(fakeFetch([{ status: 200, body: "<html>not json</html>" }]).f as never).fetchPayment("p").catch((x) => x);
    expect(junk.retryable).toBe(true);
  });

  it("times out instead of hanging, and reports it as retryable", async () => {
    const never = (async (_u: string, init: { signal?: AbortSignal }) => new Promise((_res, rej) => init.signal!.addEventListener("abort", () => rej(new Error("aborted"))))) as never;
    const g = new RazorpayGateway({ keyId: "k", keySecret: "s", webhookSecret: "w", fetch: never, timeoutMs: 30 });
    const e = await g.fetchPayment("p").catch((x) => x);
    expect(e).toBeInstanceOf(GatewayError);
    expect(e.retryable).toBe(true);
  });

  it("verifies the checkout signature as HMAC-SHA256(order|payment) with the key secret", () => {
    const g = gw(fakeFetch([]).f as never);
    const good = hmac("key-secret-xyz", "order_1|pay_1");
    expect(g.verifyCheckoutSignature("order_1", "pay_1", good)).toBe(true);
    expect(g.verifyCheckoutSignature("order_1", "pay_2", good)).toBe(false); // different payment
    expect(g.verifyCheckoutSignature("order_2", "pay_1", good)).toBe(false); // different order
    expect(g.verifyCheckoutSignature("order_1", "pay_1", hmac("hook-secret-123", "order_1|pay_1"))).toBe(false); // wrong secret
    for (const bad of ["", "zz", good.slice(1), good + "00", good.toUpperCase().replace(/[A-F]/g, "g"), "not-hex-at-all"]) expect(g.verifyCheckoutSignature("order_1", "pay_1", bad)).toBe(false);
    expect(g.verifyCheckoutSignature("order_1", "pay_1", good.toUpperCase())).toBe(true); // hex case is irrelevant
  });

  it("verifies the webhook signature over the exact raw bytes with the webhook secret", () => {
    const g = gw(fakeFetch([]).f as never);
    const body = Buffer.from('{"event":"payment.captured"}');
    const sig = hmac("hook-secret-123", body);
    expect(g.verifyWebhookSignature(body, sig)).toBe(true);
    expect(g.verifyWebhookSignature(Buffer.from('{"event": "payment.captured"}'), sig)).toBe(false); // one extra space
    expect(g.verifyWebhookSignature(body, hmac("key-secret-xyz", body))).toBe(false); // checkout secret is not the webhook secret
    expect(g.verifyWebhookSignature(body, "")).toBe(false);
  });
});

describe("MockGateway behaves like the real thing where it matters", () => {
  it("signs checkout and webhooks the way the real gateway does", () => {
    const m = new MockGateway();
    const { orderId } = { orderId: "order_x" };
    expect(m.verifyCheckoutSignature(orderId, "pay_x", m.checkoutSignature(orderId, "pay_x"))).toBe(true);
    expect(m.verifyWebhookSignature(Buffer.from("{}"), m.signWebhook("{}"))).toBe(true);
    expect(m.verifyWebhookSignature(Buffer.from("{ }"), m.signWebhook("{}"))).toBe(false);
  });
  it("refuses to refund more than was captured", async () => {
    const m = new MockGateway();
    const { orderId } = await m.createOrder({ amountPaise: 1000, currency: "INR", receipt: "r", notes: {} });
    const p = m.pay(orderId);
    await m.createRefund({ paymentId: p.id, amountPaise: 600, receipt: "a", notes: {} });
    await expect(m.createRefund({ paymentId: p.id, amountPaise: 600, receipt: "b", notes: {} })).rejects.toMatchObject({ retryable: false });
  });
});

describe("webhook sanitising", () => {
  const raw = {
    event: "payment.captured",
    payload: {
      payment: { entity: { id: "pay_1", order_id: "order_1", amount: 50000, currency: "INR", status: "captured", email: "payer@example.test", contact: "+919999999999", card: { last4: "1111", name: "A Payer" }, vpa: "x@upi", notes: { x: "y" } } },
      refund: { entity: { id: "rfnd_1", payment_id: "pay_1", amount: 100, status: "processed", receipt: "rcpt", speed_processed: "normal" } },
    },
  };
  it("keeps ids, amounts and statuses, and drops everything personal", () => {
    const s = sanitizeWebhook(raw)!;
    expect(s).toEqual({
      type: "payment.captured",
      payment: { id: "pay_1", orderId: "order_1", amountPaise: 50000, currency: "INR", status: "captured" },
      refund: { id: "rfnd_1", paymentId: "pay_1", amountPaise: 100, status: "processed", receipt: "rcpt" },
    });
    const text = JSON.stringify(s);
    for (const secret of ["payer@example.test", "+919999999999", "1111", "A Payer", "x@upi"]) expect(text).not.toContain(secret);
  });
  it("rejects bodies that are not events, and non-integer or negative amounts", () => {
    expect(sanitizeWebhook(null)).toBeNull();
    expect(sanitizeWebhook({})).toBeNull();
    expect(sanitizeWebhook({ event: 5 })).toBeNull();
    expect(sanitizeWebhook({ event: "payment.captured", payload: { payment: { entity: { id: "p", order_id: "o", amount: 10.5 } } } })!.payment).toBeUndefined();
    expect(sanitizeWebhook({ event: "payment.captured", payload: { payment: { entity: { id: "p", order_id: "o", amount: -1 } } } })!.payment).toBeUndefined();
  });
});
