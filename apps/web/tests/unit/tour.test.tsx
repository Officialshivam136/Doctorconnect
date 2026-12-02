import { describe, expect, it } from "vitest";
import { TOUR, parseTour } from "@/lib/tour";
import { en } from "@/messages/en";
import { hi } from "@/messages/hi";

describe("the guided tour", () => {
  it("has wording in both languages for every step of every role", () => {
    for (const { role, steps } of TOUR) {
      for (let i = 1; i <= steps.length; i++) {
        for (const part of ["title", "problem", "solution"]) {
          const key = `tour.${role}.${i}.${part}`;
          expect((en as Record<string, string>)[key], key).toBeTruthy();
          expect((hi as Record<string, string>)[key], `${key} (hi)`).toBeTruthy();
        }
      }
      expect((en as Record<string, string>)[`tour.role.${role}`]).toBeTruthy();
    }
  });

  it("reads the role and step from the address, and falls back safely on anything else", () => {
    expect(parseTour("doctor", "3")).toMatchObject({ index: 2, tour: { role: "doctor" } });
    expect(parseTour(null, null)).toMatchObject({ index: 0, tour: { role: "patient" } });
    for (const [r, s] of [["nobody", "1"], ["patient", "0"], ["patient", "99"], ["patient", "-1"], ["patient", "1.5"], ["patient", "abc"]]) {
      expect(parseTour(r!, s!).index, `${r} ${s}`).toBe(0);
    }
  });

  it("only ever links to pages inside this site", () => {
    for (const { steps } of TOUR) for (const s of steps) expect(s.href).toMatch(/^\/[a-z]/);
  });
});
