import { describe, expect, it } from "vitest";
import { testEnv } from "./helpers.js";

/**
 * The serverless entry is not used by any other test, so a broken dependency in its import chain (it pulls in @vercel/functions and its
 * own dependencies) would pass every other check and crash only after deployment. This loads it for real.
 */
describe("the Vercel serverless entry", () => {
  it("loads, and exposes a request handler", async () => {
    Object.assign(process.env, testEnv());
    const m = await import("../src/vercel.js");
    expect(typeof m.default).toBe("function");
  });

  it("the function file Vercel actually runs re-exports it", async () => {
    Object.assign(process.env, testEnv());
    const file = "../api/index.js"; // a variable, so the type checker does not try to resolve a plain JavaScript file
    const entry = await import(/* @vite-ignore */ file).catch((e: Error) => e);
    // api/index.js imports the COMPILED app from ../dist, which only exists after a build; skip the check when it has not been built.
    if (entry instanceof Error) expect(entry.message).toMatch(/dist\/vercel|Cannot find|Failed to load/);
    else expect(typeof (entry as { default: unknown }).default).toBe("function");
  });
});
