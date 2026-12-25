/** `PickyRemoteAccessSettings`: what the settings service gives a page, and what the Host that runs the gateway reads, from the same file. */
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyAppSettingChanges } from "../../features/app-settings/change-rules.js";
import { readAppSettings } from "../../features/app-settings/read-settings.js";
import { needsGateway, parseRemoteAccessSettings, usesQuickTunnel } from "./settings.js";

const context = { appSupportDir: path.resolve("/support"), systemLanguages: () => ["en"] };
const page = (remoteAccess?: unknown) => readAppSettings(remoteAccess === undefined ? undefined : { appearance: "light", remoteAccess }, context).settings;
/** Both readers, which may never disagree about what is open. */
function both(remoteAccess: unknown) {
  const { remoteAccess: shown } = page(remoteAccess);
  const { telegramEnabled, ...run } = parseRemoteAccessSettings({ remoteAccess });
  expect(run).toEqual(Object.fromEntries(Object.keys(run).map((key) => [key, shown[key as keyof typeof shown]])));
  expect(telegramEnabled).toBe(shown.telegram.enabled);
  return shown;
}

describe("remote access settings", () => {
  // parity: P19-217, P19-225, P19-226, P19-227
  it("are off on a fresh install, with every switch that lets somebody in off too", () => {
    const fresh = {
      enabled: false, entrance: "tailscale", cloudflareMode: "quick", cloudflareURL: "", port: 17_640, keepAwake: false, telegram: { enabled: false, notifyPickles: true, notifyWhileMacInUse: false },
      notificationChannel: "both", trustedNetworkPairing: false, webVaultAlwaysAllow: false,
    };
    expect(page().remoteAccess).toEqual(fresh);
    expect(both({})).toEqual(fresh);
    expect(needsGateway(parseRemoteAccessSettings({}))).toBe(false);
  });

  // parity: P19-219
  it("take a saved Cloudflare address for the user's own domain until a mode is chosen", () => {
    const cloudflareURL = "https://picky.example.com";
    expect([both({ cloudflareURL }).cloudflareMode, both({ cloudflareURL: "  " }).cloudflareMode, both({ cloudflareURL, cloudflareMode: "quick" }).cloudflareMode]).toEqual(["custom", "quick", "quick"]);
    expect(usesQuickTunnel(parseRemoteAccessSettings({ remoteAccess: { enabled: true, entrance: "cloudflare" } }))).toBe(true);
    expect(usesQuickTunnel(parseRemoteAccessSettings({ remoteAccess: { enabled: true, entrance: "cloudflare", cloudflareURL } }))).toBe(false);
  });

  // parity: P19-221
  it("use the default port for one outside 1024 to 65535, on read and on save", () => {
    expect([80, 1_023, 1_024, 65_535, 65_536, 0, -1].map((port) => both({ port }).port)).toEqual([17_640, 17_640, 1_024, 65_535, 17_640, 17_640, 17_640]);
    expect(applyAppSettingChanges(page(), [{ path: ["remoteAccess", "port"], value: 65_536 }]).remoteAccess.port).toBe(17_640);
  });

  // parity: P19-223
  it("run the service for the web, for Telegram, or for both", () => {
    const runs = (enabled: boolean, telegram: boolean) => needsGateway(parseRemoteAccessSettings({ remoteAccess: { enabled, telegram: { enabled: telegram } } }));
    expect([runs(false, false), runs(true, false), runs(false, true), runs(true, true)]).toEqual([false, true, true, true]);
  });

  // Not as on the Mac (contracts/windows-parity/differences.jsonl): P19-228
  it("lose only the value that is damaged or of a newer build", () => {
    const good = { enabled: true, entrance: "cloudflare", cloudflareMode: "custom", cloudflareURL: "https://a.b", port: 20_000, keepAwake: true, notificationChannel: "web", trustedNetworkPairing: true, webVaultAlwaysAllow: true, telegram: { enabled: true, notifyPickles: false, notifyWhileMacInUse: true } };
    const damaged: Record<string, [unknown, unknown]> = {
      enabled: ["yes", false], entrance: ["satellite", "tailscale"], cloudflareMode: [7, "custom"], port: ["20000", 17_640], keepAwake: [1, false], notificationChannel: ["pigeon", "both"],
      trustedNetworkPairing: ["true", false], webVaultAlwaysAllow: [1, false], telegram: ["on", { enabled: false, notifyPickles: true, notifyWhileMacInUse: false }],
    };
    for (const [key, [value, fallback]] of Object.entries(damaged)) expect(both({ ...good, [key]: value }), key).toEqual({ ...good, [key]: fallback });
    expect(both({ ...good, cloudflareURL: 5 })).toEqual({ ...good, cloudflareURL: "" });
    expect(both({ ...good, telegram: { ...good.telegram, notifyPickles: "no" } }).telegram).toEqual({ enabled: true, notifyPickles: true, notifyWhileMacInUse: true });
    expect(page({ ...good, enabled: "yes" }).appearance).toBe("light");
  });
});
