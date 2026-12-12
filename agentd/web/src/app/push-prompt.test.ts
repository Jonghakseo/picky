import { describe, expect, it } from "vitest";

import type { PushEnvironment } from "./push-policy";
import { pushPrompt, readPushPromptDismissed, rememberPushPromptDismissed } from "./push-prompt";

/** An Android Chrome over https with push set up on the Mac and the permission not asked yet. */
const ready: PushEnvironment = {
  ios: false,
  standalone: false,
  secureContext: true,
  serviceWorker: true,
  pushManager: true,
  notificationPermission: "default",
  vapidKey: true,
};

/** `subscribed: null` is "not known yet"; by default this browser has no subscription. */
const prompt = (environment: Partial<PushEnvironment>, options: { subscribed?: boolean | null; dismissed?: boolean } = {}) =>
  pushPrompt({
    environment: { ...ready, ...environment },
    subscribed: options.subscribed === null ? undefined : (options.subscribed ?? false),
    dismissed: options.dismissed ?? false,
  });

describe("the room list's notification card", () => {
  it("offers to turn notifications on where a tap can do it", () => {
    expect(prompt({})).toBe("enable");
    // Granted earlier but no subscription on this browser (cleared, or subscribed elsewhere).
    expect(prompt({ notificationPermission: "granted" })).toBe("enable");
  });

  it("is gone once notifications are on, and waits while that is still unknown", () => {
    expect(prompt({}, { subscribed: true })).toBe("hidden");
    expect(prompt({}, { subscribed: null })).toBe("hidden");
  });

  it("stays away where turning on cannot work", () => {
    expect(prompt({ notificationPermission: "denied" })).toBe("hidden");
    expect(prompt({ pushManager: false })).toBe("hidden");
    expect(prompt({ serviceWorker: false })).toBe("hidden");
    expect(prompt({ secureContext: false })).toBe("hidden");
    expect(prompt({ vapidKey: false })).toBe("hidden");
  });

  it("leads iOS Safari to the Home Screen guide, where notifications work", () => {
    expect(prompt({ ios: true, standalone: false, pushManager: false })).toBe("install");
    expect(prompt({ ios: true, standalone: true })).toBe("enable");
  });

  it("does not send iOS Safari to install when the Home Screen app could not get notifications either", () => {
    expect(prompt({ ios: true, standalone: false, vapidKey: false })).toBe("hidden");
    expect(prompt({ ios: true, standalone: false, secureContext: false })).toBe("hidden");
  });

  it("never comes back on this device after Later", () => {
    const storage = new Map<string, string>();
    const local = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value) };
    expect(readPushPromptDismissed(local)).toBe(false);
    rememberPushPromptDismissed(local);
    const dismissed = readPushPromptDismissed(local);
    expect(dismissed).toBe(true);
    expect(prompt({}, { dismissed })).toBe("hidden");
    expect(prompt({ ios: true, standalone: false }, { dismissed })).toBe("hidden");
  });

  it("keeps working where this device cannot store the choice", () => {
    const broken = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(() => rememberPushPromptDismissed(broken)).not.toThrow();
    expect(readPushPromptDismissed(broken)).toBe(false);
  });
});
