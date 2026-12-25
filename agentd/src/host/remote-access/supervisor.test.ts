import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hostRemoteAccessStatePath,
  hostRemoteHubTokenPath,
  hostRemoteQuickTunnelRestartRequestPath,
  hostRemoteRestartRequestPath,
  parseHostRemoteAccessState,
  type HostRemoteAccessState,
} from "../../remote/host-remote-access.js";
import { expectPrivateToUser } from "../../__tests__/private-path.js";
import { appSettingsPath, readRemoteAccessSettings } from "./settings.js";
import { GATEWAY_PORT_IN_USE_EXIT_STATUS, HostRemoteAccess } from "./supervisor.js";
import type { RemoteProcess, RemoteProcessSpec } from "./processes.js";

/** A process the test drives: lines in, exit when told. */
class FakeProcess implements RemoteProcess {
  readonly pid: number;
  terminated = false;
  private finish!: (exit: { code: number | null; signal: NodeJS.Signals | null }) => void;
  readonly exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => { this.finish = resolve; });

  constructor(readonly spec: RemoteProcessSpec, pid: number) {
    this.pid = pid;
  }

  line(stream: "stdout" | "stderr", line: string): void {
    this.spec.onLine(stream, line);
  }

  exit(code: number | null): void {
    this.finish({ code, signal: null });
  }

  /** Set to let the process take its time. */
  leaves: Promise<void> | undefined;

  terminate = async (): Promise<void> => {
    this.terminated = true;
    await this.leaves;
    this.exit(null);
  };
}

let appSupportDir: string;
let spawned: FakeProcess[];
let keepAwake: boolean[];
let cloudflared: string | undefined;
let leftovers: number[];
let remote: HostRemoteAccess | undefined;
let settingsWrites = 0;
/** Any file that exists stands for the gateway entry; a missing one is "not built". */
const gatewayEntry = fileURLToPath(import.meta.url);

function writeSettings(remoteAccess: Record<string, unknown>): void {
  const path = appSettingsPath(appSupportDir);
  mkdirSync(join(appSupportDir, "Settings"), { recursive: true });
  writeFileSync(path, JSON.stringify({ remoteAccess }));
  // A second write within the same millisecond must still look like a change.
  settingsWrites += 1;
  const next = new Date(Date.UTC(2026, 0, 1) + settingsWrites * 1000);
  utimesSync(path, next, next);
}

function state() {
  return parseHostRemoteAccessState(JSON.parse(readFileSync(hostRemoteAccessStatePath(appSupportDir), "utf8")));
}

function gateways(): FakeProcess[] {
  return spawned.filter((process) => process.spec.command === "node");
}

function tunnels(): FakeProcess[] {
  return spawned.filter((process) => process.spec.command === "/fake/cloudflared");
}

function start(onState?: (state: HostRemoteAccessState) => void): HostRemoteAccess {
  remote = new HostRemoteAccess({
    appSupportDir,
    hostPid: 4242,
    gateway: { command: "node", args: [gatewayEntry], env: { PICKY_GATEWAY_HOST_URL: "ws://127.0.0.1:1" } },
    spawn: (spec) => {
      const process = new FakeProcess(spec, 1000 + spawned.length);
      spawned.push(process);
      return process;
    },
    readSettings: () => readRemoteAccessSettings(appSupportDir),
    locateCloudflared: () => cloudflared,
    stopLeftoverTunnel: (pid) => { leftovers.push(pid); },
    keepAwake: (wanted) => keepAwake.push(wanted),
    ...(onState ? { onState } : {}),
    pollIntervalMs: 60_000,
  });
  remote.start();
  return remote;
}

/** Waits for the supervisor's promise chains (terminate, then start) to reach a condition. Works under fake timers. */
async function waitUntil(condition: () => boolean): Promise<void> {
  for (let index = 0; index < 100 && !condition(); index += 1) await Promise.resolve();
  expect(condition()).toBe(true);
}

beforeEach(() => {
  appSupportDir = mkdtempSync(join(tmpdir(), "picky-host-remote-"));
  spawned = [];
  keepAwake = [];
  cloudflared = undefined;
  leftovers = [];
});

afterEach(async () => {
  await remote?.stop();
  remote = undefined;
  vi.useRealTimers();
  rmSync(appSupportDir, { recursive: true, force: true });
});

describe("HostRemoteAccess", () => {
  // parity: P21-223
  it("runs nothing while remote access is off, and says so in the state file", () => {
    writeSettings({ enabled: false });
    start();
    expect(spawned).toHaveLength(0);
    expect(state()?.gateway).toEqual({ state: "stopped" });
    expect(state()?.hostPid).toBe(4242);
  });

  it("starts the gateway on the configured port with a kept hub token, and reports it running once it listens", () => {
    writeSettings({ enabled: true, port: 18_000, keepAwake: true });
    start();
    const [gateway] = gateways();
    expect(gateway?.spec.env.PICKY_GATEWAY_PORT).toBe("18000");
    const token = readFileSync(hostRemoteHubTokenPath(appSupportDir), "utf8").trim();
    expect(gateway?.spec.env.PICKY_GATEWAY_HUB_TOKEN).toBe(token);
    expect(gateway?.spec.env.PICKY_GATEWAY_HOST_URL).toBe("ws://127.0.0.1:1");
    expectPrivateToUser(hostRemoteHubTokenPath(appSupportDir));
    expect(state()?.gateway).toEqual({ state: "starting", port: 18_000 });

    gateway?.line("stdout", "picky-gateway listening on 127.0.0.1:18000");
    expect(state()?.gateway).toEqual({ state: "running", port: 18_000 });
    // Remote access with keep-awake on holds the Host's keep-awake reason.
    expect(keepAwake.at(-1)).toBe(true);
  });

  it("keeps the same hub token across Host restarts so the app's hub still connects", async () => {
    writeSettings({ enabled: true });
    start();
    const first = remote?.hubToken;
    await remote?.stop();
    start();
    expect(remote?.hubToken).toBe(first);
  });

  it("stops the gateway and the tunnel when the user turns remote access off", async () => {
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick", keepAwake: true });
    start();
    gateways()[0]?.line("stdout", "picky-gateway listening on 127.0.0.1:17640");
    expect(tunnels()).toHaveLength(1);

    writeSettings({ enabled: false, entrance: "cloudflare", cloudflareMode: "quick", keepAwake: true });
    remote?.poll();
    await waitUntil(() => gateways()[0]?.terminated === true && tunnels()[0]?.terminated === true);
    expect(state()?.gateway).toEqual({ state: "stopped" });
    expect(state()?.quickTunnel).toEqual({ state: "stopped" });
    expect(keepAwake.at(-1)).toBe(false);
  });

  it("starts a new gateway on a new port", async () => {
    writeSettings({ enabled: true, port: 18_001 });
    start();
    writeSettings({ enabled: true, port: 18_002 });
    remote?.poll();
    await waitUntil(() => gateways().length === 2);
    expect(gateways().map((process) => process.spec.env.PICKY_GATEWAY_PORT)).toEqual(["18001", "18002"]);
    expect(gateways()[0]?.terminated).toBe(true);
  });

  // parity: P24-006
  // parity: P24-009
  it("turned on again waits for the gateway before it to let go of the port, for 3 seconds at most", async () => {
    vi.useFakeTimers();
    writeSettings({ enabled: true });
    const running = start();
    const toggle = (): void => {
      for (const enabled of [false, true]) {
        writeSettings({ enabled });
        running.poll();
      }
    };
    let leave!: () => void;
    gateways()[0]!.leaves = new Promise((resolve) => { leave = resolve; });
    toggle();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(gateways()).toHaveLength(1);
    leave();
    await vi.advanceTimersByTimeAsync(0);
    expect(gateways()).toHaveLength(2);

    gateways()[1]!.leaves = new Promise((resolve) => { leave = resolve; });
    toggle();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(gateways()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(gateways()).toHaveLength(3);
    leave();
  });

  // parity: P24-004
  it("runs the same gateway with the web closed while only Telegram is on", async () => {
    writeSettings({ enabled: false, telegram: { enabled: true } });
    start();
    writeSettings({ enabled: true, telegram: { enabled: true } });
    remote?.poll();
    await waitUntil(() => gateways().length === 2);
    expect(gateways().map(({ spec }) => spec.env.PICKY_GATEWAY_WEB)).toEqual(["0", "1"]);
  });

  // parity: P24-011, P24-056
  it("keeps what the gateway and the tunnel print, in files that stay small", () => {
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick" });
    start();
    const { logs: gateway } = gateways()[0]!.spec;
    const { logs: tunnel } = tunnels()[0]!.spec;
    const MB = 1024 * 1024;
    for (const [log, name, limit, copies] of [[gateway.stdout, "gateway.stdout.log", 5 * MB, 3], [gateway.stderr, "gateway.stderr.log", 5 * MB, 3], [tunnel.stderr, "cloudflared.log", 2 * MB, 1]] as const) {
      const file = join(appSupportDir, "Logs", name);
      for (let run = 0; run < copies + 1; run += 1) {
        log!.append(`run ${run}\n`);
        truncateSync(file, limit - 1);
        log!.append(".");
        expect(statSync(file).size, name).toBe(limit);
      }
      log!.append("newest\n");
      expect(readFileSync(file, "utf8")).toBe("newest\n");
      const kept = readdirSync(join(appSupportDir, "Logs")).filter((entry) => entry.startsWith(`${name}.`)).sort();
      expect(kept).toEqual(Array.from({ length: copies }, (_, index) => `${name}.${index + 1}`));
    }
  });

  // parity: P24-013
  it("restarts a gateway that exited, with backoff, and lets the computer sleep meanwhile", async () => {
    vi.useFakeTimers();
    writeSettings({ enabled: true, keepAwake: true });
    start();
    expect(keepAwake.at(-1)).toBe(true);
    gateways()[0]?.exit(1);
    await waitUntil(() => state()?.gateway.state === "failed");
    expect(state()?.gateway).toMatchObject({ state: "failed", reason: "exited", exitStatus: 1 });
    expect(keepAwake.at(-1)).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(gateways()).toHaveLength(2);
  });

  it("keeps trying a busy port, so the Host takes over once the app's own gateway lets it go", async () => {
    vi.useFakeTimers();
    writeSettings({ enabled: true });
    start();
    writeSettings({ enabled: true, keepAwake: true });
    remote?.poll();
    for (let attempt = 0; attempt < 7; attempt += 1) {
      gateways().at(-1)?.exit(GATEWAY_PORT_IN_USE_EXIT_STATUS);
      await waitUntil(() => state()?.gateway.state === "failed");
      await vi.advanceTimersByTimeAsync(60_000);
      // Each try keeps saying the port is busy, and holds no keep-awake for a gateway that is not there.
      expect(state()?.gateway).toMatchObject({ state: "failed", reason: "portInUse" });
    }
    expect(gateways()).toHaveLength(8);
    expect(keepAwake.filter((wanted) => wanted).length).toBe(1);
    gateways().at(-1)?.line("stdout", "picky-gateway listening on 127.0.0.1:17640");
    expect(state()?.gateway).toEqual({ state: "running", port: 17_640 });
  });

  it("starts a failed gateway now when the app asks to try again", async () => {
    vi.useFakeTimers();
    writeSettings({ enabled: true });
    start();
    gateways()[0]?.exit(GATEWAY_PORT_IN_USE_EXIT_STATUS);
    await waitUntil(() => state()?.gateway.state === "failed");
    writeFileSync(hostRemoteRestartRequestPath(appSupportDir), `${Date.now()}\n`);
    remote?.poll();
    await waitUntil(() => gateways().length === 2);
  });

  it("starts even a running gateway again when a Host's own client asks, and reports each state to it", async () => {
    writeSettings({ enabled: true, port: 18_003 });
    const states: string[] = [];
    const running = start((next) => states.push(next.gateway.state));
    gateways()[0]?.line("stdout", "picky-gateway listening on 127.0.0.1:18003");
    running.restartGateway();
    await waitUntil(() => gateways().length === 2);
    expect(gateways()[0]?.terminated).toBe(true);
    expect(states.filter((next, index) => next !== states[index - 1])).toEqual(["stopped", "starting", "running", "stopped", "starting"].slice(states[0] === "stopped" ? 0 : 1));
  });

  it("keeps running when the settings file cannot be read for a moment", async () => {
    writeSettings({ enabled: true });
    start();
    writeFileSync(appSettingsPath(appSupportDir), "{ half-written");
    remote?.poll();
    expect(gateways()[0]?.terminated).toBe(false);
    expect(state()?.gateway.state).toBe("starting");
  });

  it("gives cloudflared no Picky credential", () => {
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick" });
    remote = new HostRemoteAccess({
      appSupportDir,
      hostPid: 4242,
      gateway: { command: "node", args: [], env: { PATH: "/usr/bin", HOME: "/Users/me", PICKY_GATEWAY_HOST_TOKEN: "secret", PICKY_AGENTD_TOKEN: "secret", PICKY_GATEWAY_HOST_URL: "ws://127.0.0.1:1" } },
      spawn: (spec) => {
        const process = new FakeProcess(spec, 2000 + spawned.length);
        spawned.push(process);
        return process;
      },
      locateCloudflared: () => cloudflared,
      stopLeftoverTunnel: (pid) => { leftovers.push(pid); },
      pollIntervalMs: 60_000,
    });
    remote.start();
    expect(tunnels()[0]?.spec.env).toEqual({ PATH: "/usr/bin", HOME: "/Users/me" });
    // The gateway itself still links to the Host.
    expect(gateways()[0]?.spec.env.PICKY_GATEWAY_HOST_TOKEN).toBe("secret");
  });

  // parity: P24-048, P24-049
  it("runs cloudflared for a temporary address and publishes the address once the edge registers it", () => {
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick", port: 18_100 });
    start();
    const [tunnel] = tunnels();
    expect(tunnel?.spec.args).toContain("http://127.0.0.1:18100");
    expect(readFileSync(join(appSupportDir, "Remote", "cloudflared.pid"), "utf8").trim()).toBe(String(tunnel?.pid));

    tunnel?.line("stderr", "2026-12-10T00:00:00Z INF |  https://Calm-River-Words.trycloudflare.com  |");
    expect(state()?.quickTunnel).toEqual({ state: "starting" });
    expect(state()?.publicUrl).toBeUndefined();
    tunnel?.line("stderr", "2026-12-10T00:00:01Z INF Registered tunnel connection connIndex=0");
    expect(state()?.quickTunnel).toEqual({ state: "running", url: "https://calm-river-words.trycloudflare.com" });
    expect(state()?.publicUrl).toBe("https://calm-river-words.trycloudflare.com");
  });

  // parity: P24-055
  it("stops the tunnel that a crash left behind, once, before it opens another", async () => {
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick" });
    const pidFile = join(appSupportDir, "Remote", "cloudflared.pid");
    mkdirSync(join(appSupportDir, "Remote"), { recursive: true });
    writeFileSync(pidFile, "4711\n");
    start();
    expect([leftovers, tunnels().length]).toEqual([[4711], 1]);
    expect(readFileSync(pidFile, "utf8").trim()).toBe(String(tunnels()[0]!.pid));
    await remote!.stop();
    expect(existsSync(pidFile)).toBe(false);
    for (const damaged of ["", "-1", "abc"]) {
      writeFileSync(pidFile, damaged);
      start();
      await remote!.stop();
    }
    expect(leftovers).toEqual([4711]);
  });

  it("keeps the temporary address away from the user's own cloudflared configuration", () => {
    // Without a config of its own, cloudflared reads ~/.cloudflared/config.yml, whose ingress rules beat --url
    // and end in http_status:404 for every request to the temporary address.
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick", port: 18_100 });
    mkdirSync(join(appSupportDir, "Remote"), { recursive: true });
    writeFileSync(join(appSupportDir, "Remote", "cloudflared-quick-tunnel.yml"), "ingress:\n  - service: http_status:404\n");
    start();
    const args = tunnels()[0]?.spec.args ?? [];
    expect(args[0]).toBe("tunnel");
    const configPath = args[args.indexOf("--config") + 1];
    expect(args.indexOf("--config")).toBeGreaterThan(0);
    expect(configPath).toBe(join(appSupportDir, "Remote", "cloudflared-quick-tunnel.yml"));
    expect(readFileSync(configPath ?? "", "utf8")).toBe("");

  });

  it("does not give cloudflared's notice about the empty config as the reason a tunnel failed", async () => {
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick" });
    start();
    const tunnel = tunnels()[0];
    const configPath = join(appSupportDir, "Remote", "cloudflared-quick-tunnel.yml");
    // Printed on every start (cloudflared 2026.12.0); the run then ends without any other error.
    tunnel?.line("stderr", `2026-12-13T11:19:29Z ERR Configuration file ${configPath} was empty`);
    tunnel?.exit(1);
    await waitUntil(() => state()?.quickTunnel.state === "failed");
    expect(state()?.quickTunnel).toEqual({ state: "failed", exitStatus: 1 });
  });

  it("reports a config it cannot write as a failed tunnel and tries again", async () => {
    vi.useFakeTimers();
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick" });
    // A folder where Picky's config file would go: the write fails.
    const configPath = join(appSupportDir, "Remote", "cloudflared-quick-tunnel.yml");
    mkdirSync(configPath, { recursive: true });
    expect(() => start()).not.toThrow();
    expect(tunnels()).toHaveLength(0);
    expect(state()?.quickTunnel).toMatchObject({ state: "failed", message: expect.stringContaining("EISDIR") });
    rmSync(configPath, { recursive: true });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tunnels()).toHaveLength(1);
    expect(state()?.quickTunnel).toEqual({ state: "starting" });
  });

  // parity: P24-054
  it("keeps the tunnel and its address when only the gateway restarts", async () => {
    vi.useFakeTimers();
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick" });
    start();
    gateways()[0]?.exit(1);
    await waitUntil(() => state()?.gateway.state === "failed");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(gateways()).toHaveLength(2);
    expect(tunnels()).toHaveLength(1);
    expect(tunnels()[0]?.terminated).toBe(false);
  });

  // parity: P24-052
  it("starts a tunnel Cloudflare deleted again, for a new address", async () => {
    vi.useFakeTimers();
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick" });
    start();
    tunnels()[0]?.line("stderr", "2026-12-10T00:00:00Z ERR Register tunnel error from server side error=\"Unauthorized: Tunnel not found\"");
    await waitUntil(() => tunnels()[0]?.terminated === true);
    expect(state()?.quickTunnel.state).toBe("failed");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tunnels()).toHaveLength(2);
  });

  it("gets a new temporary address when the app says the running one does not reach Picky, and only then", async () => {
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick" });
    start();
    tunnels()[0]?.line("stderr", "2026-12-10T00:00:00Z INF |  https://calm-river.trycloudflare.com  |");
    tunnels()[0]?.line("stderr", "2026-12-10T00:00:01Z INF Registered tunnel connection connIndex=0");
    expect(state()?.quickTunnel).toEqual({ state: "running", url: "https://calm-river.trycloudflare.com" });

    // The gateway's "try again" leaves a running tunnel and its address alone.
    writeFileSync(hostRemoteRestartRequestPath(appSupportDir), `${Date.now()}\n`);
    remote?.poll();
    expect(tunnels()).toHaveLength(1);
    expect(tunnels()[0]?.terminated).toBe(false);

    writeFileSync(hostRemoteQuickTunnelRestartRequestPath(appSupportDir), `${Date.now()}\n`);
    remote?.poll();
    await waitUntil(() => tunnels().length === 2);
    expect(tunnels()[0]?.terminated).toBe(true);
    expect(state()?.quickTunnel).toEqual({ state: "starting" });
    expect(state()?.publicUrl).toBeUndefined();
    tunnels()[1]?.line("stderr", "2026-12-10T00:01:00Z INF |  https://other-words.trycloudflare.com  |");
    tunnels()[1]?.line("stderr", "2026-12-10T00:01:01Z INF Registered tunnel connection connIndex=0");
    expect(state()?.publicUrl).toBe("https://other-words.trycloudflare.com");

    // The same request read again is not a new one.
    remote?.poll();
    expect(tunnels()).toHaveLength(2);
  });

  it("says cloudflared is missing and finds it once it is installed", async () => {
    vi.useFakeTimers();
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick" });
    start();
    expect(state()?.quickTunnel).toEqual({ state: "notInstalled" });
    cloudflared = "/fake/cloudflared";
    await vi.advanceTimersByTimeAsync(30_000);
    expect(tunnels()).toHaveLength(1);
  });

  it("publishes the user's own Cloudflare address without running a tunnel", () => {
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "custom", cloudflareURL: "picky.example.com/" });
    start();
    expect(tunnels()).toHaveLength(0);
    expect(state()?.publicUrl).toBe("https://picky.example.com");
  });

  it("does not bring back a tunnel the settings turned off while the old one was still stopping", async () => {
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick", port: 18_201 });
    start();
    // A slow stop: the first tunnel exits only when the test says so.
    const first = tunnels()[0];
    if (!first) throw new Error("no tunnel");
    let release!: () => void;
    first.terminate = () => { first.terminated = true; return new Promise<void>((done) => { release = done; }); };
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick", port: 18_202 });
    remote?.poll();
    writeSettings({ enabled: false, entrance: "cloudflare", cloudflareMode: "quick", port: 18_202 });
    remote?.poll();
    release();
    await waitUntil(() => first.terminated);
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
    expect(tunnels()).toHaveLength(1);
    expect(state()?.quickTunnel).toEqual({ state: "stopped" });
  });

  it("keeps running when the tunnel's pid file cannot be written", () => {
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick" });
    // A folder where the pid file would go: the write fails.
    mkdirSync(join(appSupportDir, "Remote", "cloudflared.pid"), { recursive: true });
    expect(() => start()).not.toThrow();
    expect(tunnels()).toHaveLength(1);
  });

  it("says the gateway is not built instead of retrying a missing entry", () => {
    writeSettings({ enabled: true });
    remote = new HostRemoteAccess({
      appSupportDir,
      hostPid: 4242,
      gateway: { command: "node", args: [join(appSupportDir, "missing", "main.js")], env: {} },
      spawn: (spec) => {
        const process = new FakeProcess(spec, 3000);
        spawned.push(process);
        return process;
      },
      pollIntervalMs: 60_000,
    });
    remote.start();
    expect(spawned).toHaveLength(0);
    expect(state()?.gateway).toMatchObject({ state: "failed", reason: "notBuilt" });
  });

  it("removes the state file and stops everything when the Host stops", async () => {
    cloudflared = "/fake/cloudflared";
    writeSettings({ enabled: true, entrance: "cloudflare", cloudflareMode: "quick" });
    start();
    await remote?.stop();
    expect(gateways()[0]?.terminated).toBe(true);
    expect(tunnels()[0]?.terminated).toBe(true);
    expect(existsSync(hostRemoteAccessStatePath(appSupportDir))).toBe(false);
    expect(existsSync(hostRemoteHubTokenPath(appSupportDir))).toBe(true);
  });
});
