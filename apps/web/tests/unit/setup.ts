import "@testing-library/jest-dom/vitest"; // types for the matchers
import * as matchers from "@testing-library/jest-dom/matchers";
import { afterEach, expect } from "vitest";
import { cleanup } from "@testing-library/react";
// Register the matchers on the `expect` this file itself imports. The package's own vitest entry loads vitest through
// CommonJS, and which copy of `expect` it extends depended on how the worker loaded it (single-file runs failed).
expect.extend(matchers);
afterEach(() => cleanup());
// jsdom has no <dialog> behaviour: give it the two methods the Modal uses.
if (typeof HTMLDialogElement !== "undefined") {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
}
