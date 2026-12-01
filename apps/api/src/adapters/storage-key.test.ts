import { describe, expect, it } from "vitest";
import { credentialKey, isCredentialKeyOf } from "./storage.js";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

describe("a doctor's document key", () => {
  it("accepts every key this system itself issues, whatever the file is called", () => {
    for (const name of ["registration.pdf", "my scan (final) v2.jpeg", "नाम.png", "a".repeat(300) + ".pdf", "..hidden", "weird///name", "tab\tname"]) {
      expect(isCredentialKeyOf(ME, credentialKey(ME, name)), name).toBe(true);
    }
  });

  it("refuses anything that could reach another doctor's folder or leave the prefix", () => {
    const own = credentialKey(ME, "doc.pdf").split("/").pop();
    for (const key of [
      `credentials/${OTHER}/${own}`, // someone else's prefix
      `credentials/${ME}/../${OTHER}/${own}`, // traversal into their folder
      `credentials/${ME}/..%2F${OTHER}/x.pdf`, `credentials/${ME}/sub/${own}`, // extra path segment
      `credentials/${ME}/`, `credentials/${ME}`, `credentials/${ME}//${own}`, // no file name
      `credentials/${ME}/${own}/`, `credentials/${ME}/..`, `credentials/${ME}/a..b/../x`,
      `credentials/${ME}/${own}\0.pdf`, `credentials/${ME}/${own} `, `/credentials/${ME}/${own}`, `credentials\\${ME}\\${own}`,
      `Credentials/${ME}/${own}`, ``,
    ]) expect(isCredentialKeyOf(ME, key), JSON.stringify(key)).toBe(false);
  });
});
