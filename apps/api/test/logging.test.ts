import { describe, expect, it } from "vitest";
import pino from "pino";
import { REDACT_PATHS } from "../src/platform/logger.js";
import { loadConfig } from "../src/platform/config.js";
import { testEnv } from "./helpers.js";

describe("logging redaction", () => {
  it("never writes tokens, passwords or OTP codes", () => {
    const lines: string[] = [];
    const log = pino({ redact: { paths: REDACT_PATHS, censor: "[REDACTED]" } }, { write: (s: string) => void lines.push(s) });
    log.info({
      req: { headers: { authorization: "Bearer SECRET-JWT", cookie: "dc_refresh=SECRET-REFRESH" } },
      body: { password: "SECRET-PW", code: "123456", refreshToken: "SECRET-RT", mfaToken: "SECRET-MFA" },
    }, "request");
    const out = lines.join("");
    for (const s of ["SECRET-JWT", "SECRET-REFRESH", "SECRET-PW", "123456", "SECRET-RT", "SECRET-MFA"]) expect(out).not.toContain(s);
  });
});

describe("config safety", () => {
  it("refuses weak secrets", () => {
    expect(() => loadConfig(testEnv({ JWT_ACCESS_SECRET: "short" }) as any)).toThrow(/JWT_ACCESS_SECRET/);
  });
  it("refuses console OTP senders and insecure cookies in production", () => {
    expect(() => loadConfig(testEnv({ NODE_ENV: "production" }) as any)).toThrow(/COOKIE_SECURE/);
    expect(() => loadConfig(testEnv({ NODE_ENV: "production", COOKIE_SECURE: "true" }) as any)).toThrow(/Console OTP/);
  });
});
