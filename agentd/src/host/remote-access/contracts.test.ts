/**
 * The files the app and a background Host share for remote access are fixed across versions (contracts/host-remote-access/README.md):
 * a new app and an older Host read each other's. This is agentd's half; PickyTests/PickyHostRemoteAccessContractTests.swift is the app's.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { hostRemoteAccessStatePath, hostRemoteHubTokenPath, hostRemoteQuickTunnelRestartRequestPath, parseHostRemoteAccessState } from "../../remote/host-remote-access.js";
import { readRemoteNotificationChannel } from "../../gateway/push/remote-alerts.js";
import { parseRemoteAccessSettings, readRemoteEntrance } from "./settings.js";
import { ensureHubToken, HostRemoteAccess } from "./supervisor.js";

const fixtures = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "contracts", "host-remote-access");
const read = (name: string): string => readFileSync(join(fixtures, name), "utf8");

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "picky-remote-contract-"));
  dirs.push(dir);
  return dir;
}

describe("remote access files shared with the app", () => {
  it("reads the settings the app writes", () => {
    expect(parseRemoteAccessSettings(JSON.parse(read("settings.json")))).toEqual({
      enabled: true,
      entrance: "cloudflare",
      cloudflareMode: "quick",
      cloudflareURL: "",
      port: 17_640,
      keepAwake: true,
      telegramEnabled: true,
    });
  });

  it("reads where the app sends Pickle notifications, as the gateway does without the app", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "Settings"), { recursive: true });
    copyFileSync(join(fixtures, "settings.json"), join(dir, "Settings", "settings.json"));
    expect(readRemoteNotificationChannel(dir)).toBe("web");
  });

  it("reads the trusted network switch and the entrance the app writes, as the gateway does without the app", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "Settings"), { recursive: true });
    copyFileSync(join(fixtures, "settings.json"), join(dir, "Settings", "settings.json"));
    expect(readRemoteEntrance(dir)).toEqual({ entrance: "cloudflare", trustedNetworkPairing: true, webVaultAlwaysAllow: true });
  });

  it("watches the app's quick tunnel restart file", () => {
    expect(hostRemoteQuickTunnelRestartRequestPath(fixtures)).toBe(join(fixtures, "Remote", "quick-tunnel-restart-request"));
    expect(read("quick-tunnel-restart-request").trim()).not.toBe("");
  });

  it("reads every state fixture", () => {
    for (const name of readdirSync(fixtures).filter((file) => file.startsWith("state-"))) {
      expect(parseHostRemoteAccessState(JSON.parse(read(name))), name).toBeDefined();
    }
  });

  it("writes a state with the fixtures' fields and nothing the app does not know", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, "Settings"), { recursive: true });
    copyFileSync(join(fixtures, "settings.json"), join(dir, "Settings", "settings.json"));
    const remote = new HostRemoteAccess({
      appSupportDir: dir,
      hostPid: 4242,
      gateway: { command: "node", args: [], env: {} },
      spawn: (spec) => {
        const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(() => {});
        if (spec.args.length === 0) queueMicrotask(() => spec.onLine("stdout", "picky-gateway listening on 127.0.0.1:17640"));
        else queueMicrotask(() => {
          spec.onLine("stderr", "INF |  https://calm-river-words.trycloudflare.com  |");
          spec.onLine("stderr", "INF Registered tunnel connection connIndex=0");
        });
        return { pid: 1, exited, terminate: async () => {} };
      },
      locateCloudflared: () => "/fake/cloudflared",
      stopLeftoverTunnel: () => {},
      pollIntervalMs: 60_000,
    });
    remote.start();
    await new Promise((done) => setTimeout(done, 10));
    const written = JSON.parse(readFileSync(hostRemoteAccessStatePath(dir), "utf8")) as Record<string, unknown>;
    const fixture = JSON.parse(read("state-running.json")) as Record<string, unknown>;
    expect({ ...written, updatedAt: fixture.updatedAt }).toEqual(fixture);
    await remote.stop();
  });

  it("keeps a hub token it finds, as written by an earlier Host", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "Remote"), { recursive: true });
    copyFileSync(join(fixtures, "hub-token"), hostRemoteHubTokenPath(dir));
    expect(ensureHubToken(dir)).toBe(read("hub-token").trim());
  });
});
