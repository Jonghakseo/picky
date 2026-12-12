import { describe, expect, it } from "vitest";

import { REMOTE_LIMITS } from "../../../../src/remote/constants";
import { ANY_ATTACHMENT_ACCEPT, FILE_ACCEPT, attachChoices, isImageFile, tooLargeToSend, uploadFailure } from "./attachment";

describe("the attach button", () => {
  it("asks an Android phone for camera, photos or files, and opens a computer's or an iPhone's one picker at once", () => {
    expect(attachChoices({ touchScreen: true, ios: false })).toEqual(["camera", "photos", "files"]);
    expect(attachChoices({ touchScreen: false, ios: false })).toBeNull();
    // iOS's own sheet for one input already offers Take Photo, Photo Library and Choose File.
    expect(attachChoices({ touchScreen: true, ios: true })).toBeNull();
  });

  it("lists PDFs and text files for Files, and everything together for a computer", () => {
    for (const type of ["application/pdf", "text/*", ".md", ".log", ".json", ".csv"]) expect(FILE_ACCEPT.split(",")).toContain(type);
    expect(FILE_ACCEPT.split(",")).not.toContain("image/*");
    expect(ANY_ATTACHMENT_ACCEPT.split(",")).toEqual(["image/*", ...FILE_ACCEPT.split(",")]);
  });
});

describe("an attachment before it is sent", () => {
  it("tells a picture from a document by type, or by name when the browser gives no type", () => {
    expect(isImageFile({ type: "image/heic", name: "IMG_1.HEIC" })).toBe(true);
    expect(isImageFile({ type: "", name: "shot.PNG" })).toBe(true);
    expect(isImageFile({ type: "application/pdf", name: "a.pdf" })).toBe(false);
    expect(isImageFile({ type: "", name: "notes.md" })).toBe(false);
  });

  it("is held back only when its size is refused for sure: 20 MB for a photo or PDF, 5 MB for text", () => {
    expect(tooLargeToSend({ type: "image/jpeg", name: "a.jpg", size: REMOTE_LIMITS.uploadBytes })).toBe(false);
    expect(tooLargeToSend({ type: "application/pdf", name: "a.pdf", size: REMOTE_LIMITS.uploadBytes + 1 })).toBe(true);
    expect(tooLargeToSend({ type: "text/plain", name: "a.log", size: REMOTE_LIMITS.uploadTextBytes + 1 })).toBe(true);
    expect(tooLargeToSend({ type: "", name: "a.log", size: REMOTE_LIMITS.uploadTextBytes })).toBe(false);
    // No type and no telling name: the gateway decides by the bytes, under the upload limit.
    expect(tooLargeToSend({ type: "", name: "scan", size: REMOTE_LIMITS.uploadTextBytes + 1 })).toBe(false);
  });

  it("names the gateway's refusal so the composer can say why", () => {
    expect(uploadFailure(415)).toBe("unsupported");
    expect(uploadFailure(413)).toBe("tooLarge");
    expect(uploadFailure(503)).toBe("other");
    expect(uploadFailure(undefined)).toBe("other");
  });
});
