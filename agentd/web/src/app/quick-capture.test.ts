/**
 * What the quick capture sheet decides before anything leaves: which reminder each quick choice means on this device's clock,
 * what is refused and why, how a failure is worded, where an unsent draft is kept, and how a share fills the sheet.
 */
import { describe, expect, it } from "vitest";
import { REMOTE_INBOX_LIMITS } from "../../../src/remote/constants";
import {
  CAPTURE_DRAFT_KEY,
  CAPTURE_REQUEST_KEY,
  captureFailureKey,
  captureProblem,
  capturePrefill,
  captureRequestKey,
  customTimeBounds,
  captureCleanupOnSuccess,
  loadCaptureDraft,
  localDateTimeValue,
  mergeCaptureDraft,
  parseLocalDateTime,
  reminderChoices,
  reminderTime,
  saveCaptureDraft,
} from "./quick-capture";

/** 2026-12-13 14:20:30 on this machine's own clock, whatever its time zone. */
const afternoon = new Date(2026, 11, 13, 14, 20, 30);

describe("the reminder choices", () => {
  it("mean an hour later to the next minute, 18:00 today and 09:00 tomorrow on this device's clock", () => {
    expect(reminderTime("inHour", afternoon)).toEqual(new Date(2026, 11, 13, 15, 21, 0));
    expect(reminderTime("tonight", afternoon)).toEqual(new Date(2026, 11, 13, 18, 0, 0));
    expect(reminderTime("tomorrow", afternoon)).toEqual(new Date(2026, 11, 14, 9, 0, 0));
    expect(reminderTime("now", afternoon)).toBeUndefined();
  });

  it("leave an exact hour as it is, and roll tomorrow over a month's end", () => {
    expect(reminderTime("inHour", new Date(2026, 11, 13, 9, 0, 0))).toEqual(new Date(2026, 11, 13, 10, 0, 0));
    expect(reminderTime("tomorrow", new Date(2026, 11, 31, 22, 0))).toEqual(new Date(2027, 0, 1, 9, 0, 0));
  });

  it("offer this evening only while it is still an hour or more away", () => {
    expect(reminderChoices(afternoon)).toEqual(["now", "inHour", "tonight", "tomorrow", "custom"]);
    expect(reminderChoices(new Date(2026, 11, 13, 16, 59))).toContain("tonight");
    expect(reminderChoices(new Date(2026, 11, 13, 17, 0))).toEqual(["now", "inHour", "tomorrow", "custom"]);
  });

  it("read the device's date and time field on its own clock, and bound it to the next minute up to 90 days", () => {
    expect(parseLocalDateTime("2026-12-20T07:45")).toEqual(new Date(2026, 11, 20, 7, 45));
    expect(parseLocalDateTime("")).toBeUndefined();
    expect(localDateTimeValue(new Date(2026, 0, 5, 8, 3))).toBe("2026-01-05T08:03");
    expect(customTimeBounds(afternoon)).toEqual({ min: "2026-12-13T14:21", max: localDateTimeValue(new Date(afternoon.getTime() + REMOTE_INBOX_LIMITS.scheduleMaxMs)) });
  });
});

describe("what the sheet refuses before anything leaves", () => {
  const ok = { title: "Buy milk", body: "" };

  it("needs a title, and keeps it within the Host's 120 characters", () => {
    expect(captureProblem({ title: " \n ", body: "notes" }, undefined, afternoon)).toEqual({ key: "capture.error.titleRequired" });
    expect(captureProblem({ title: "가".repeat(121), body: "" }, undefined, afternoon)).toEqual({ key: "capture.error.titleTooLong", limit: 120 });
    expect(captureProblem({ title: "가".repeat(120), body: "" }, undefined, afternoon)).toBeUndefined();
  });

  it("takes a time only after now and within 90 days", () => {
    expect(captureProblem(ok, new Date(afternoon.getTime() - 1), afternoon)).toEqual({ key: "capture.error.timePassed" });
    expect(captureProblem(ok, new Date(afternoon.getTime() + REMOTE_INBOX_LIMITS.scheduleMaxMs + 60_000), afternoon)).toEqual({ key: "capture.error.timeTooFar" });
    expect(captureProblem(ok, reminderTime("tomorrow", afternoon), afternoon)).toBeUndefined();
    expect(captureProblem(ok, undefined, afternoon)).toBeUndefined();
  });

  it("takes at most the Host's 10 files, before the socket's own check would drop the command unanswered", () => {
    expect(captureProblem(ok, undefined, afternoon, 10)).toBeUndefined();
    expect(captureProblem(ok, undefined, afternoon, 11)).toEqual({ key: "capture.error.tooManyFiles", limit: 10 });
  });
});

describe("a failed add", () => {
  it("is worded from the Host's reason, the Mac being away, or a lost upload", () => {
    expect(captureFailureKey({ code: "rateLimited", reason: "inboxRateLimited" })).toBe("capture.error.rateLimited");
    expect(captureFailureKey({ code: "rateLimited", reason: "inboxScheduleLimited" })).toBe("capture.error.scheduleLimited");
    expect(captureFailureKey({ code: "rejected", reason: "inboxFull" })).toBe("capture.error.full");
    expect(captureFailureKey({ code: "macOffline" })).toBe("capture.error.macOffline");
    expect(captureFailureKey({ code: "notFound" })).toBe("capture.error.attachment");
    expect(captureFailureKey({ code: "rejected" })).toBe("capture.error.failed");
  });

  it("says it is not known whether the add went in when it left and no answer came", () => {
    expect(captureFailureKey({ code: "timeout", reason: "inboxOutcomeUnknown" })).toBe("capture.error.unknown");
    expect(captureFailureKey({ code: "timeout" })).toBe("capture.error.unknown");
  });
});

describe("the key of an add tried again", () => {
  function memoryStorage() {
    const saved = new Map<string, string>();
    return { saved, getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value), removeItem: (key: string) => void saved.delete(key) };
  }
  let made = 0;
  const makeKey = () => `k_${(made += 1)}`;
  const content = { title: "Pay the invoice", body: "Before Friday", files: ["receipt.jpg:120400:"], when: "inHour" };

  it("starts a new note after clearing the text or after half an hour, not on a quick retry", () => {
    const storage = memoryStorage();
    const key = captureRequestKey(storage, content, makeKey, 0);
    expect(captureRequestKey(storage, content, makeKey, 60_000)).toBe(key);
    const next = captureRequestKey(storage, content, makeKey, 30 * 60_000);
    expect(next).not.toBe(key);
    saveCaptureDraft(storage, { title: "", body: "" });
    expect(captureRequestKey(storage, content, makeKey, 31 * 60_000)).not.toBe(next);
  });

  it("keeps a newer retry when the earlier sheet's answer arrives late", () => {
    const storage = memoryStorage();
    captureRequestKey(storage, content, makeKey);
    const clearFirst = captureCleanupOnSuccess(storage);
    const changed = { ...content, title: "Other invoice" };
    const next = captureRequestKey(storage, changed, makeKey);
    expect(clearFirst()).toBe(false);
    expect(captureRequestKey(storage, changed, makeKey)).toBe(next);
  });

  it("stays while the same add is tried again, across a reload, and goes once it went in", () => {
    const storage = memoryStorage();
    const first = captureRequestKey(storage, content, makeKey);
    // "In an hour" gives another moment on the retry; the choice is the same, so the add is the same.
    expect(captureRequestKey(storage, { ...content }, makeKey)).toBe(first);
    expect(storage.saved.get(CAPTURE_REQUEST_KEY)).not.toContain("invoice");

    captureCleanupOnSuccess(storage)();
    expect(captureRequestKey(storage, content, makeKey)).not.toBe(first);
  });

  it("clears stale text on success when storage was full, but keeps edits made after submitting", () => {
    const storage = memoryStorage();
    saveCaptureDraft(storage, { title: "Old", body: "" });
    captureRequestKey(storage, { ...content, title: "Old" }, makeKey);
    const full = { ...storage, setItem: () => { throw new Error("QuotaExceededError"); } };
    saveCaptureDraft(full, content);
    captureRequestKey(full, content, makeKey);
    expect(loadCaptureDraft(full).title).toBe("Old");
    const clearSubmitted = captureCleanupOnSuccess(full);
    expect(clearSubmitted()).toBe(true);
    expect(loadCaptureDraft(storage)).toEqual({ title: "", body: "" });
    expect(storage.getItem(CAPTURE_REQUEST_KEY)).toBeNull();

    saveCaptureDraft(storage, content);
    captureRequestKey(storage, content, makeKey);
    const lateSuccess = captureCleanupOnSuccess(storage);
    saveCaptureDraft(storage, { title: "Next", body: "" });
    expect(lateSuccess()).toBe(false);
    expect(loadCaptureDraft(storage).title).toBe("Next");
    expect(storage.getItem(CAPTURE_REQUEST_KEY)).toBeNull();
  });

  it("changes when the title, the notes, a file, or the time chosen changes", () => {
    const storage = memoryStorage();
    const keys = [
      captureRequestKey(storage, content, makeKey),
      captureRequestKey(storage, { ...content, title: "Pay the invoices" }, makeKey),
      captureRequestKey(storage, { ...content, title: "Pay the invoices", body: "" }, makeKey),
      captureRequestKey(storage, { ...content, title: "Pay the invoices", body: "", files: [] }, makeKey),
      captureRequestKey(storage, { ...content, title: "Pay the invoices", body: "", files: [], when: "tomorrow" }, makeKey),
    ];
    expect(new Set(keys).size).toBe(5);
  });
});

describe("the draft kept on this device", () => {
  it("survives closing the sheet and goes once it is empty", () => {
    const saved = new Map<string, string>();
    const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value), removeItem: (key: string) => void saved.delete(key) };
    saveCaptureDraft(storage, { title: "Call the dentist", body: "Ask about Friday" });
    expect(loadCaptureDraft(storage)).toEqual({ title: "Call the dentist", body: "Ask about Friday" });
    saveCaptureDraft(storage, { title: "", body: "" });
    expect(saved.has(CAPTURE_DRAFT_KEY)).toBe(false);
    expect(loadCaptureDraft(storage)).toEqual({ title: "", body: "" });
  });
});

describe("a share from another app", () => {
  it("fills the title with its first line and the notes with the rest, files kept for the chips", () => {
    const photo = new File([new Uint8Array([1])], "photo.jpg", { type: "image/jpeg" });
    expect(capturePrefill({ title: "Great article", text: "Worth reading", url: "https://a.example/x" }, [photo])).toEqual({
      title: "Great article",
      body: "Worth reading\nhttps://a.example/x",
      files: [photo],
    });
    expect(capturePrefill({ title: "", text: "", url: "https://a.example/x" }, [])).toEqual({ title: "https://a.example/x", body: "", files: [] });
  });

  it("keeps the whole text in the notes when its first line is too long for a title", () => {
    const long = "가".repeat(130);
    const prefill = capturePrefill({ title: "", text: long, url: "" }, []);
    expect([...prefill.title]).toHaveLength(120);
    expect(prefill.body).toBe(long);
  });

  it("goes after a draft already in the sheet, whose title wins", () => {
    expect(mergeCaptureDraft({ title: "", body: "" }, { title: "Shared", body: "Notes" })).toEqual({ title: "Shared", body: "Notes" });
    expect(mergeCaptureDraft({ title: "Mine", body: "my note" }, { title: "Shared", body: "Notes" })).toEqual({ title: "Mine", body: "my note\nShared\nNotes" });
  });
});
