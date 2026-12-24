import { describe, expect, it } from "vitest";
import { parseDeviceRunInput } from "../../cli/device-control-cli.js";
import {
  DEVICE_CONTROL_NO_HOVER_MESSAGE,
  DeviceControlRequestSchema,
  DeviceControlRunInputSchema,
  DeviceControlRunResultSchema,
  DeviceControlStepSchema,
} from "./schema.js";

const click = { op: "click", target: { ref: "w123:s00000001:4" } };

describe("device control IR", () => {
  it("accepts every step kind the executor understands", () => {
    const steps = [
      { op: "snapshot", app: "com.apple.TextEdit", window: "Untitled", query: "Save", max: 40 },
      { op: "read", target: { app: "com.apple.TextEdit", role: "textbox", index: 1 } },
      { op: "wait_for", target: { ref: "w1:s0000000a:2" }, gone: true, value: "x", timeoutMs: 8000 },
      { op: "expect", target: { app: "a", nameContains: "Plan" }, value: "Pro", checked: true },
      { op: "click", target: { app: "a", role: "button", name: "Save" }, action: "show_menu", timeoutMs: 1000, optional: true },
      { op: "set", target: { app: "a", role: "checkbox", id: "agree" }, checked: true },
      { op: "set", target: { app: "a", role: "combobox" }, value: "Pro" },
      { op: "type", target: { app: "a", role: "textbox" }, text: "", replace: true },
      { op: "key", app: "a", combo: "cmd+s" },
      { op: "menu", app: "a", path: ["File", "Export…"] },
      { op: "open", app: "com.apple.TextEdit" },
      { op: "scroll", target: { ref: "w1:s0000000a:2" }, direction: "down" },
      { op: "authorize", app: "com.google.Chrome", files: ["/Users/me/report.pdf"] },
      { op: "authorize", app: "com.google.Chrome" },
      { op: "indicate", app: "com.google.Chrome", title: "Roadmap - Notion" },
      { op: "indicate", app: "com.google.Chrome", title: "Request a Certificate of Employment · Haneul Sh", titleCut: true },
      { op: "consent_watch", app: "com.google.Chrome", active: true },
      { op: "confirm", label: "Go" },
      { op: "snapshot", app: "com.apple.TextEdit", frames: true },
      { op: "pointer", target: { ref: "w1:s0000000a:2" } },
      { op: "pointer", target: { app: "a", role: "combobox", name: "Levels" }, x: 4, y: 8, gesture: "right_click" },
      { op: "pointer", app: "com.openai.codex", window: "Settings", x: 640.5, y: 0, gesture: "double_click" },
      { op: "screenshot", app: "com.openai.codex", window: "Settings" },
      { op: "click", target: { app: "ru.keepcoder.Telegram", role: "cell", nameContains: "Saved" }, action: "show_alternate_ui" },
      { op: "choose_file", app: "ru.keepcoder.Telegram", files: ["/Users/me/Downloads/notes.md"] },
      { op: "choose_file", app: "ru.keepcoder.Telegram", window: "123", files: ["/Users/me/a.md", "/Users/me/b.md"], timeoutMs: 8000 },
    ];
    for (const step of steps) expect(DeviceControlStepSchema.safeParse(step).success, JSON.stringify(step)).toBe(true);
  });

  it("takes a pointer step at one place only: a target, or an app with a position in its window", () => {
    const refused = [
      { op: "pointer", app: "a" },
      { op: "pointer", app: "a", x: 10 },
      { op: "pointer", target: { ref: "w1:s0000000a:2" }, y: 3 },
      { op: "pointer", target: { ref: "w1:s0000000a:2" }, app: "a", x: 1, y: 1 },
      { op: "pointer", target: { ref: "w1:s0000000a:2" }, window: "Settings" },
      { op: "pointer", app: "a", x: -1, y: 5 },
      { op: "pointer", app: "a", x: 1, y: 5, gesture: "drag" },
      // Picky cannot move a pointer in another app; hover-only controls show with click action show_alternate_ui.
      { op: "pointer", app: "a", x: 1, y: 5, gesture: "hover" },
      { op: "pointer", app: "a", x: 1, y: 5, action: "press" },
      { op: "screenshot" },
      { op: "screenshot", app: "a", path: "/tmp/a.png" },
    ];
    for (const step of refused) expect(DeviceControlStepSchema.safeParse(step).success, JSON.stringify(step)).toBe(false);
  });

  it("tells a caller that asks for hover to use click with show_alternate_ui", () => {
    const body = JSON.stringify({ steps: [{ op: "pointer", app: "a", x: 1, y: 5, gesture: "hover" }] });
    expect(() => parseDeviceRunInput(body)).toThrow(DEVICE_CONTROL_NO_HOVER_MESSAGE);
  });

  it("takes a file with a Windows drive only on Windows", () => {
    const step = { op: "choose_file", app: "app", files: ["C:\\Users\\me\\a.pdf"] };
    expect(DeviceControlStepSchema.safeParse(step).success).toBe(process.platform === "win32");
  });

  it("takes a choose_file step only with absolute files, at most ten", () => {
    for (const files of [[], ["notes.md"], ["~/Downloads/notes.md"], Array.from({ length: 11 }, (_, i) => `/f${i}`)]) {
      expect(DeviceControlStepSchema.safeParse({ op: "choose_file", app: "a", files }).success, JSON.stringify(files)).toBe(false);
    }
    expect(DeviceControlStepSchema.safeParse({ op: "choose_file", files: ["/a"] }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "choose_file", app: "a", file: "/a" }).success).toBe(false);
  });

  it("takes a consent_watch step only with whether the watch begins or ends", () => {
    expect(DeviceControlStepSchema.safeParse({ op: "consent_watch", app: "com.google.Chrome" }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "consent_watch", app: "com.google.Chrome", active: "yes" }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "consent_watch", app: "com.google.Chrome", active: false, seconds: 5 }).success).toBe(false);
  });

  it("refuses refs that are not the full snapshot receipt form, so a short row id never reaches the executor", () => {
    for (const ref of ["e4", "w123:s1:4", "w123:s00000001", "123:s00000001:4", "w123:sZZZZZZZZ:4", "w123:s00000001:x"]) {
      expect(DeviceControlStepSchema.safeParse({ op: "click", target: { ref } }).success, ref).toBe(false);
    }
  });

  it("refuses a misspelled or unknown field instead of silently dropping it", () => {
    expect(DeviceControlStepSchema.safeParse({ ...click, timeout: 5000 }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "click", target: { ref: "w1:s00000001:1", app: "a" } }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "click", target: { app: "a", role: "slider" } }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "drag", target: { app: "a" } }).success).toBe(false);
  });

  it("takes an indicate step only with the tab's title, and no window or position the app would have to trust", () => {
    expect(DeviceControlStepSchema.safeParse({ op: "indicate", app: "com.google.Chrome" }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "indicate", app: "com.google.Chrome", title: "" }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "indicate", app: "com.google.Chrome", title: "x".repeat(1_001) }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "indicate", app: "com.google.Chrome", title: "Plan", window: "Plan" }).success).toBe(false);
  });

  it("requires what each step cannot do without", () => {
    expect(DeviceControlStepSchema.safeParse({ op: "set", target: { app: "a" } }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "open" }).success).toBe(false);
    // open launches an app; web addresses are picky chrome's.
    expect(DeviceControlStepSchema.safeParse({ op: "open", url: "https://a.example" }).success).toBe(false);
    // authorize carries only the app and, for an upload, its absolute files.
    expect(DeviceControlStepSchema.safeParse({ op: "authorize", app: "com.google.Chrome" }).success).toBe(true);
    expect(DeviceControlStepSchema.safeParse({ op: "authorize", app: "com.google.Chrome", files: ["/Users/me/a.pdf"] }).success).toBe(true);
    expect(DeviceControlStepSchema.safeParse({ op: "authorize", app: "com.google.Chrome", files: ["a.pdf"] }).success).toBe(false);
    // The old read-only marker is gone: authorize never asks, so there is nothing for it to opt out of.
    expect(DeviceControlStepSchema.safeParse({ op: "authorize", app: "com.google.Chrome", look: true }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "scroll", app: "com.apple.Notes", direction: "down", amount: 2 }).success).toBe(true);
    expect(DeviceControlStepSchema.safeParse({ op: "scroll", direction: "down" }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "scroll", app: "a", direction: "sideways" }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "menu", app: "a", path: [] }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "type", target: { app: "a" } }).success).toBe(false);
    expect(DeviceControlStepSchema.safeParse({ op: "click", target: { role: "button", name: "Save" } }).success).toBe(false);
  });

  it("bounds the number of steps and the time budget, and defaults the budget to a minute", () => {
    expect(DeviceControlRunInputSchema.safeParse({ steps: [] }).success).toBe(false);
    expect(DeviceControlRunInputSchema.safeParse({ steps: Array.from({ length: 32 }, () => click) }).success).toBe(true);
    expect(DeviceControlRunInputSchema.safeParse({ steps: Array.from({ length: 33 }, () => click) }).success).toBe(false);
    expect(DeviceControlRunInputSchema.parse({ steps: [click], limits: {} }).limits?.maxDurationMs).toBe(60_000);
    expect(DeviceControlRunInputSchema.safeParse({ steps: [click], limits: { maxDurationMs: 300_000 } }).success).toBe(true);
    expect(DeviceControlRunInputSchema.safeParse({ steps: [click], limits: { maxDurationMs: 300_001 } }).success).toBe(false);
    expect(DeviceControlRunInputSchema.safeParse({ steps: [click], limits: { maxDurationMs: 0 } }).success).toBe(false);
  });

  it("describes a full request with its caller and a mandatory budget", () => {
    const request = { version: 1, caller: { surface: "cli", origin: "desktop", sessionId: "pickle-1", label: "Notes", turn: 3 }, steps: [click], limits: { maxDurationMs: 60_000 } };
    expect(DeviceControlRequestSchema.safeParse(request).success).toBe(true);
    for (const turn of [0, -1, 1.5]) expect(DeviceControlRequestSchema.safeParse({ ...request, caller: { ...request.caller, turn } }).success, String(turn)).toBe(false);
    expect(DeviceControlRequestSchema.safeParse({ ...request, caller: { surface: "cli", origin: "external" } }).success).toBe(true);
    expect(DeviceControlRequestSchema.safeParse({ ...request, version: 2 }).success).toBe(false);
    expect(DeviceControlRequestSchema.safeParse({ ...request, caller: { ...request.caller, origin: "automation" } }).success).toBe(false);
    expect(DeviceControlRequestSchema.safeParse({ ...request, limits: undefined }).success).toBe(false);
  });
});

describe("device control result", () => {
  it("reads the run result the app reports, with optional evidence and next action", () => {
    const result = {
      status: "stopped",
      steps: [
        { index: 0, op: "snapshot", dispatched: false, effect: "observed", retrySafe: true, elapsedMs: 4, snapshot: "w1:s00000001:1 window" },
        { index: 1, op: "click", dispatched: true, effect: "suspected_noop", evidence: "delivery_accepted", retrySafe: false, next: "observe_before_retry", elapsedMs: 900, detail: "No change." },
      ],
      snapshotRefs: ["w1:s00000001:1"],
    };
    expect(DeviceControlRunResultSchema.parse(result)).toEqual(result);
  });

  it("carries the image file a screenshot step saved", () => {
    const step = { index: 0, op: "screenshot", dispatched: false, effect: "observed", retrySafe: true, elapsedMs: 40, imagePath: "/var/folders/T/PickyDeviceScreenshots/window-1.png" };
    expect(DeviceControlRunResultSchema.parse({ status: "completed", steps: [step] }).steps[0]?.imagePath).toBe(step.imagePath);
  });

  it("reads the settings refusal and no longer knows a phone refusal", () => {
    const step = { index: 0, op: "click", dispatched: false, effect: "refused", retrySafe: true, elapsedMs: 0 };
    expect(DeviceControlRunResultSchema.safeParse({ status: "refused", steps: [{ ...step, next: "turned_off" }] }).success).toBe(true);
    expect(DeviceControlRunResultSchema.safeParse({ status: "refused", steps: [{ ...step, next: "needs_desktop" }] }).success).toBe(false);
  });

  it("refuses an effect or next action outside the contract", () => {
    const step = { index: 0, op: "click", dispatched: true, effect: "confirmed", retrySafe: true, elapsedMs: 1 };
    expect(DeviceControlRunResultSchema.safeParse({ status: "completed", steps: [{ ...step, effect: "great" }] }).success).toBe(false);
    expect(DeviceControlRunResultSchema.safeParse({ status: "completed", steps: [{ ...step, next: "try_again" }] }).success).toBe(false);
    expect(DeviceControlRunResultSchema.safeParse({ status: "done", steps: [step] }).success).toBe(false);
  });
});
