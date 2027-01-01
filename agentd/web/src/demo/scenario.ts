/**
 * `?demo=1&state=<name>`: the few screens that a demo session cannot reach by
 * tapping, because they depend on who this device is (not paired yet, on iOS
 * outside the Home Screen app) or on what the Mac sent (no Pickles, Mac
 * asleep). Review builds and the screenshot sweep use these; the real app
 * never reads them, because `state` only matters inside the `demo` branch.
 */
import type { PlatformFacts } from "../app/platform";
import type { AppStore } from "../app/store";
import type { DemoOptions } from "./demo-transport";

export type DemoScenario =
  | "unpaired" | "locked" | "install" | "revoked" | "offline" | "empty" | "ios" | "appClosed"
  /** The gateway out of reach (Mac asleep or tunnel down), and this device without a network. */
  | "unreachable" | "deviceOffline"
  /**
   * Safari on an iPhone opened on a Tailscale address: `neverReached` never paired here, so the "can't reach your Mac"
   * screen instead of the rooms; `unreachableSafari` paired, so the rooms with the connection details' Tailscale and Private Relay lines.
   */
  | "neverReached" | "unreachableSafari"
  /** Push set up on the Mac and this browser able to receive it, notifications not on yet. */
  | "pushPrompt"
  /** An alarm ringing on the Mac, and one Pickle's notifications off on this phone. */
  | "alarm"
  /** A moment after the page opens, another Pickle starts waiting for an answer (the in-app notice). */
  | "attention"
  /** The Mac never answers a send, so its "sending" bubble stays; and a send the Mac refuses. */
  | "sending" | "sendFailed"
  /** Every room's snapshot waits for the browser check to release it (a cold start that shows the saved copy first). */
  | "slowSnapshots"
  /** A gateway from before the tool history: activity summaries fold out their count grid. */
  | "oldGateway"
  /** Another app shared a link, a note, a photo and a PDF (`/share?id=demo-share`), paired or not yet. */
  | "share" | "shareUnpaired"
  /** The same share, but its origin was not confirmed (another web page may have posted it): the screen asks first. */
  | "shareUnverified"
  /** The same, with a long text and a long file name holding direction controls. */
  | "shareUnverifiedLong"
  /** The gateway revoked this phone because nobody used it: the pairing screen says why. */
  | "inactiveRevoked"
  /** The Mac lets the phone choose Always allow on a Vault approval. */
  | "vaultAlways"
  /** Remote access locked by a device or the messenger owner: only the lock screen. */
  | "remoteLocked"
  /** Chrome on an Android phone with push set up: settings say how to show a notification Chrome hid as possible spam. */
  | "android";

const SCENARIOS = new Set<string>([
  "unpaired", "locked", "install", "revoked", "offline", "empty", "ios", "appClosed", "unreachable", "deviceOffline", "neverReached", "unreachableSafari", "pushPrompt", "alarm",
  "attention", "sending", "sendFailed", "slowSnapshots", "oldGateway", "share", "shareUnpaired", "remoteLocked",
  "shareUnverified", "shareUnverifiedLong", "inactiveRevoked", "vaultAlways", "android",
]);

export function readScenario(value: string | null): DemoScenario | undefined {
  return value && SCENARIOS.has(value) ? (value as DemoScenario) : undefined;
}

/** What the fake Mac sends for this scenario. */
export function scenarioTransportOptions(scenario: DemoScenario | undefined): DemoOptions {
  return {
    macConnected: scenario !== "offline",
    // Picky.app quit while the background Host keeps the Mac reachable (docs/host-background-mode.md U6).
    appClosed: scenario === "appClosed",
    noPickles: scenario === "empty",
    dropSocket: scenario === "unreachable" || scenario === "unreachableSafari" || scenario === "deviceOffline",
    // `ios` too: the Home Screen card shows only where push is set up on the Mac.
    pushConfigured: scenario === "pushPrompt" || scenario === "ios" || scenario === "android",
    alarmRinging: scenario === "alarm",
    startsWaitingLater: scenario === "attention",
    holdSnapshots: scenario === "slowSnapshots",
    oldGateway: scenario === "oldGateway",
    vaultAlwaysAllow: scenario === "vaultAlways",
    ...(scenario === "sending" ? { sendOutcome: "hold" as const } : scenario === "sendFailed" ? { sendOutcome: "refuse" as const } : {}),
  };
}

/** An iPhone in Safari: no Home Screen app, so pairing and push are both blocked. `android`: Chrome on an Android phone. */
export function scenarioPlatform(scenario: DemoScenario | undefined, platform: PlatformFacts): PlatformFacts {
  if (scenario === "android") return { ...platform, ios: false, android: true, iosSafari: false, deviceName: "Android" };
  if (scenario === "neverReached" || scenario === "unreachableSafari") {
    return { ...platform, ios: true, android: false, iosSafari: true, tailnet: true, standalone: scenario === "unreachableSafari", deviceName: "iPhone" };
  }
  if (scenario !== "install" && scenario !== "ios") return platform;
  return { ...platform, ios: true, android: false, iosSafari: true, standalone: false, deviceName: "iPhone" };
}

/** Where the shell starts: paired unless the scenario is about getting paired. */
export function scenarioPairing(scenario: DemoScenario | undefined): AppStore["pairing"]["value"] {
  if (scenario === "unpaired" || scenario === "locked" || scenario === "install" || scenario === "shareUnpaired" || scenario === "inactiveRevoked") return "unpaired";
  if (scenario === "revoked") return "revoked";
  if (scenario === "neverReached") return "unreachable";
  return "paired";
}

/** `locked`: the gateway's per-IP lockout with 7 minutes left, as the pairing screen counts it down. */
export function scenarioPairLockedUntil(scenario: DemoScenario | undefined, nowMs: number): number | undefined {
  return scenario === "locked" ? nowMs + 7 * 60_000 - 1_000 : undefined;
}

/** `deviceOffline`: the browser reports no network (`navigator.onLine`). */
export function scenarioDeviceOnline(scenario: DemoScenario | undefined): boolean {
  return scenario !== "deviceOffline";
}

/** `remoteLocked`: the app opens on the lock screen, as after a lock or a launch while locked. */
export function scenarioRemoteLocked(scenario: DemoScenario | undefined): boolean {
  return scenario === "remoteLocked";
}
