import { describe, expect, it } from "vitest";
import { isBrokenPipeError } from "./broken-pipe.js";

const failure = (code?: string) => Object.assign(new Error("write failed"), code === undefined ? {} : { code });

describe("isBrokenPipeError", () => {
  it("knows the ways Windows reports a reader that is gone, and no other failure", () => {
    for (const code of ["EPIPE", "EOF", "ECONNRESET", "ERR_STREAM_DESTROYED"]) expect(isBrokenPipeError(failure(code), "win32")).toBe(true);
    for (const code of ["ENOSPC", "EIO", undefined]) expect(isBrokenPipeError(failure(code), "win32")).toBe(false);
  });

  it("accepts only EPIPE on macOS, so another failure is still thrown", () => {
    expect(isBrokenPipeError(failure("EPIPE"), "darwin")).toBe(true);
    for (const code of ["EOF", "ECONNRESET", "ERR_STREAM_DESTROYED", undefined]) expect(isBrokenPipeError(failure(code), "darwin")).toBe(false);
  });
});
