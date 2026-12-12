import { describe, expect, it } from "vitest";

import type { PushEnvironment } from "./push-policy";
import { turnOnPush } from "./push";
import { pushPrompt, readPushPromptDismissed, rememberPushPromptDismissed } from "./push-prompt";
import type { Transport } from "./transport";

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

describe("turning notifications on spends the card's offer", () => {
  const memory = () => {
    const values = new Map<string, string>();
    return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
  };
  const transport = {} as Transport;

  it("keeps the card away after notifications were turned on and then off in settings", async () => {
    const storage = memory();
    const result = await turnOnPush(transport, "key", false, { enable: async () => "enabled", storage });
    expect(result.enabled).toBe(true);
    // Turned off later: no subscription any more, and the card must not offer again.
    expect(pushPrompt({ environment: ready, subscribed: false, dismissed: readPushPromptDismissed(storage) })).toBe("hidden");
  });

  it("leaves the offer when turning on did not work", async () => {
    for (const outcome of ["dismissed", "failed"] as const) {
      const storage = memory();
      await turnOnPush(transport, "key", false, { enable: async () => outcome, storage });
      expect(readPushPromptDismissed(storage)).toBe(false);
    }
  });
});
