import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trackKeyboardInset, type KeyboardWindow } from "./keyboard-inset-tracker";

// iPhone 17, Home Screen app and a 328pt keyboard, as iOS 27 reported them.
const full = 812;
const withKeyboard = full - 328;
const composer = { tagName: "TEXTAREA" };
const button = { tagName: "BUTTON" };

function phone(pageHeight = full) {
  const viewport = Object.assign(new EventTarget(), { height: pageHeight, offsetTop: 0, scale: 1 });
  const document = Object.assign(new EventTarget(), { activeElement: null as object | null, visibilityState: "visible", documentElement: { clientHeight: pageHeight } });
  const view = Object.assign(new EventTarget(), { innerHeight: pageHeight, visualViewport: viewport, document });
  let inset = -1;
  const stop = trackKeyboardInset(view as unknown as KeyboardWindow, (next) => (inset = next));
  const fire = (type: string, target: object): void => {
    const event = new Event(type);
    Object.defineProperty(event, "target", { value: target });
    document.dispatchEvent(event);
  };
  return {
    inset: () => inset,
    stop,
    /** What `visualViewport` says, with or without telling the page. */
    report(height: number, event?: "resize"): void {
      viewport.height = height;
      if (event) viewport.dispatchEvent(new Event(event));
    },
    focus(field: object): void {
      document.activeElement = field;
      fire("focusin", field);
    },
    blur(): void {
      const left = document.activeElement!;
      document.activeElement = null;
      fire("focusout", left);
    },
    tap: (target: object) => fire("click", target),
    type: (field: object) => fire("input", field),
    /** The Home Screen app while its keyboard is up: iOS shrinks `innerHeight` too and scrolls the page. */
    scrolled(innerHeight: number, offsetTop: number): void {
      view.innerHeight = innerHeight;
      viewport.offsetTop = offsetTop;
    },
    zoom(scale: number): void {
      viewport.height = (viewport.height * viewport.scale) / scale;
      viewport.scale = scale;
      viewport.dispatchEvent(new Event("resize"));
    },
    leave(): void {
      document.visibilityState = "hidden";
      fire("visibilitychange", document);
    },
    comeBack(): void {
      document.visibilityState = "visible";
      fire("visibilitychange", document);
    },
    restore: () => view.dispatchEvent(new Event("pageshow")),
  };
}

describe("trackKeyboardInset", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function typing() {
    const page = phone();
    page.focus(composer);
    page.report(withKeyboard, "resize");
    expect(page.inset()).toBe(328);
    return page;
  }

  it("drops the inset on return when the keyboard closed in the background without an event", () => {
    const page = typing();
    page.leave();
    page.report(full);
    page.comeBack();
    expect(page.inset()).toBe(0);
  });

  it("drops the inset when the height returns only after the page is back, still without an event", () => {
    const page = typing();
    page.leave();
    page.comeBack();
    page.report(full);
    vi.runAllTimers();
    expect(page.inset()).toBe(0);
  });

  it.each(["comeBack", "restore"] as const)("ignores the old height iOS keeps after %s, though the composer kept its focus", (back) => {
    const page = typing();
    page.leave();
    page[back]();
    if (back === "restore") page.comeBack();
    vi.runAllTimers();
    page.report(withKeyboard, "resize");
    expect(page.inset()).toBe(0);
  });

  it("ignores the old height when innerHeight recovers only after the return", () => {
    const page = phone();
    page.focus(composer);
    page.scrolled(416, 396);
    page.report(392, "resize");
    page.leave();
    page.comeBack();
    page.scrolled(full, 0);
    page.report(392, "resize");
    expect(page.inset()).toBe(0);
  });

  // iOS 27 readings. innerHeight drops by what iOS scrolled, so it says nothing about the keyboard.
  it.each([
    { where: "Safari, scrolled by part of the keyboard", clientHeight: 714, innerHeight: 498, height: 384, offsetTop: 216, inset: 114 },
    { where: "the Home Screen app after a return", clientHeight: 812, innerHeight: 714, height: 416, offsetTop: 98, inset: 298 },
    { where: "the Home Screen app, scrolled by all of it", clientHeight: 812, innerHeight: 416, height: 416, offsetTop: 396, inset: 0 },
  ])("puts the composer's bottom edge at the visible bottom in $where", ({ clientHeight, innerHeight, height, offsetTop, inset }) => {
    const page = phone(clientHeight);
    page.focus(composer);
    page.scrolled(innerHeight, offsetTop);
    page.report(height, "resize");
    expect(page.inset()).toBe(inset);
    page.scrolled(clientHeight, 0);
    page.report(clientHeight, "resize");
    expect(page.inset()).toBe(0);
  });

  it("keeps ignoring an old height that only wavers or is pinched", () => {
    const page = typing();
    page.leave();
    page.comeBack();
    page.report(withKeyboard - 24, "resize");
    expect(page.inset()).toBe(0);
    page.zoom(1.2);
    expect(page.inset()).toBe(0);
  });

  it("lifts the composer again when the keyboard comes back by itself", () => {
    const page = typing();
    page.leave();
    page.comeBack();
    page.report(full, "resize");
    expect(page.inset()).toBe(0);
    page.report(withKeyboard, "resize");
    expect(page.inset()).toBe(328);
  });

  it("lifts the composer again when the full height showed only briefly, without an event", () => {
    const page = typing();
    page.leave();
    page.comeBack();
    vi.advanceTimersByTime(30);
    page.report(full);
    vi.advanceTimersByTime(50);
    page.report(withKeyboard, "resize");
    expect(page.inset()).toBe(328);
  });

  it("lifts the composer again on typing, if its keyboard stayed up all along", () => {
    const page = typing();
    page.leave();
    page.comeBack();
    page.type(composer);
    expect(page.inset()).toBe(328);
  });

  it("lifts the composer again when a tap opens a keyboard of the same height", () => {
    const page = typing();
    page.leave();
    page.comeBack();
    page.tap(button);
    expect(page.inset()).toBe(0);
    page.tap(composer);
    expect(page.inset()).toBe(328);
  });

  it("has no inset for a keyboard that belongs to no field on the page", () => {
    const page = phone();
    page.report(withKeyboard, "resize");
    expect(page.inset()).toBe(0);
  });

  it("closes the gap after the field loses focus, but not under the tap that took it", () => {
    const page = typing();
    page.blur();
    expect(page.inset()).toBe(328);
    vi.runAllTimers();
    expect(page.inset()).toBe(0);
  });

  it("keeps the inset while focus moves to another field", () => {
    const page = typing();
    page.blur();
    page.focus({ tagName: "INPUT", type: "text" });
    expect(page.inset()).toBe(328);
    vi.runAllTimers();
    expect(page.inset()).toBe(328);
  });

  it("stops listening and settling once the room closes", () => {
    const page = typing();
    page.blur();
    page.stop();
    vi.runAllTimers();
    page.report(full, "resize");
    page.comeBack();
    expect(page.inset()).toBe(328);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops checking a height that never recovers", () => {
    const page = typing();
    page.leave();
    page.comeBack();
    vi.advanceTimersByTime(1300);
    expect(vi.getTimerCount()).toBe(0);
  });
});
