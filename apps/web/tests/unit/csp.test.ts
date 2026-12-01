import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
const headersFor = async (env: Record<string, string>) => {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  vi.resetModules();
  const config = (await import("../../next.config")).default;
  const rules = await config.headers!();
  return Object.fromEntries(rules[0]!.headers.map((h) => [h.key, h.value]));
};

describe("security headers", () => {
  it("production sends a Content-Security-Policy that locks down framing, plugins and foreign origins but allows Razorpay's checkout", async () => {
    const h = await headersFor({ NODE_ENV: "production" });
    const csp = h["Content-Security-Policy"]!;
    for (const d of ["default-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"]) expect(csp, d).toContain(d);
    expect(csp).toMatch(/script-src [^;]*https:\/\/checkout\.razorpay\.com/);
    expect(csp).toMatch(/frame-src [^;]*https:\/\/api\.razorpay\.com/);
    expect(csp).not.toMatch(/script-src [^;]*\*/);
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("localhost");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
  });

  it("extra connect origins (the document bucket) are added only when they are plain https origins", async () => {
    const h = await headersFor({ NODE_ENV: "production", CSP_CONNECT_EXTRA: "https://docs.s3.ap-south-1.amazonaws.com, http://evil.test, https://x.test/path; script-src *" });
    const connect = h["Content-Security-Policy"]!.split("; ").find((d) => d.startsWith("connect-src"))!;
    expect(connect).toContain("https://docs.s3.ap-south-1.amazonaws.com");
    expect(connect).not.toContain("evil.test");
    expect(connect).not.toContain("/path");
    expect(h["Content-Security-Policy"]).not.toContain("script-src *");
  });
});
