import { describe, expect, it } from "vitest";
import { sanitizeForJson } from "./sanitize-for-json.js";

// What a whole payload looks like on the socket is covered in server.test.ts; these are the string edges it does not reach.
describe("sanitizeForJson", () => {
  it("replaces each lone surrogate and keeps valid pairs", () => {
    expect(sanitizeForJson("a\ud83db")).toBe("a\uFFFDb");
    expect(sanitizeForJson("a\ude00b")).toBe("a\uFFFDb");
    expect(sanitizeForJson("tail\ud83d")).toBe("tail\uFFFD");
    expect(sanitizeForJson("\ude00\ud83d")).toBe("\uFFFD\uFFFD");
    expect(sanitizeForJson("ok \ud83d\ude00 한글")).toBe("ok \ud83d\ude00 한글");
    expect(sanitizeForJson("")).toBe("");
  });
});
