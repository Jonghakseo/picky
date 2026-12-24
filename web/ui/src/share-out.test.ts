/**
 * "Share" to another app: offered only where the browser can share what would go, and started only by a tap.
 */
import { describe, expect, it } from "vitest";

import { canShareFiles, canShareText, previewSharePlan, shareOut } from "./share-out";

const androidChrome = {
  share: async () => undefined,
  // Chrome's list: images, PDF, plain text and a few more by extension; not Markdown or logs.
  canShare: (data: ShareData) => !data.files || data.files.every((file) => /\.(png|jpe?g|pdf|txt)$/.test(file.name)),
};

describe("whether Share is offered", () => {
  it("is not offered where the browser has no share sheet (most computer browsers)", () => {
    expect(canShareText({})).toBe(false);
    expect(canShareText(undefined)).toBe(false);
    expect(canShareFiles([new File([], "a.png")], {})).toBe(false);
  });

  it("is offered for text where the browser shares, and for a file only of a type it takes", () => {
    expect(canShareText(androidChrome)).toBe(true);
    expect(canShareFiles([new File([], "photo.png", { type: "image/png" })], androidChrome)).toBe(true);
    expect(canShareFiles([new File([], "notes.md", { type: "text/plain" })], androidChrome)).toBe(false);
    // `share` without `canShare` (an older browser) shares text but cannot be asked about files.
    expect(canShareText({ share: async () => undefined })).toBe(true);
    expect(canShareFiles([new File([], "photo.png")], { share: async () => undefined })).toBe(false);
  });

  it("shares a previewed file as itself, falls back to its text for a whole text file, and offers nothing else", () => {
    const files = { files: true, text: true };
    const textOnly = { files: false, text: true };
    expect(previewSharePlan({ kind: "pdf" }, files)).toBe("file");
    expect(previewSharePlan({ kind: "image" }, textOnly)).toBeNull();
    expect(previewSharePlan({ kind: "markdown" }, textOnly)).toBe("text");
    expect(previewSharePlan({ kind: "markdown" }, files)).toBe("file");
    const partial = { kind: "markdown", truncated: true } as const;
    expect(previewSharePlan(partial, { ...files, android: true })).toBe("file");
    expect(previewSharePlan(partial, { ...textOnly, android: true })).toBeNull();
    // Only part of a long file came to the phone: sharing it as text would pass on a cut copy.
    expect(previewSharePlan({ kind: "text", truncated: true }, textOnly)).toBeNull();
    expect(previewSharePlan({ kind: "html" }, files)).toBeNull();
    expect(previewSharePlan({ kind: "directory" }, files)).toBeNull();
  });
});

describe("a share", () => {
  it("tells a closed share sheet from a failure", async () => {
    const abort = Object.assign(new Error("closed"), { name: "AbortError" });
    expect(await shareOut({ text: "x" }, { share: async () => Promise.reject(abort) })).toBe("cancelled");
    // The tap that asked is too long ago (a large file still arriving): the caller can keep the file and ask for a new tap.
    const late = Object.assign(new Error("activation"), { name: "NotAllowedError" });
    expect(await shareOut({ text: "x" }, { share: async () => Promise.reject(late) })).toBe("notAllowed");
    expect(await shareOut({ text: "x" }, { share: async () => Promise.reject(new Error("broken")) })).toBe("failed");
    expect(await shareOut({ text: "x" }, androidChrome)).toBe("shared");
    expect(await shareOut({ text: "x" }, {})).toBe("failed");
  });
});
