/**
 * Remote access over real processes: a Host started for a client without the Mac app runs the gateway and is its hub, so a phone pairs with
 * nothing but a window of the Host; and a Host beside the Mac app leaves the hub's place to the app, as before.
 *
 * Throwaway Hosts (mock runtime) with their own support folders and free ports. Loopback only: no tunnel, no Tailscale, no Telegram.
 */
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import WebSocket from "ws";
import { freePort } from "../../gateway/dev/host-process.js";
import { hostRemoteHubTokenPath } from "../../remote/host-remote-access.js";
import { open, runCleanups, startHost, supportFolder } from "../__tests__/background-host.js";
import { startRealHost, type Peer, type RealHost } from "../__tests__/real-host.js";
import type { RemoteAccessState } from "../remote-access-protocol.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
  await runCleanups();
}, 60_000);

const stateOf = (frame: Record<string, unknown> | undefined): RemoteAccessState | undefined => (frame?.type === "remoteAccessSnapshot" ? (frame.state as RemoteAccessState) : undefined);
/** The newest state, once it fits. */
async function until(window: Peer, fits: (state: RemoteAccessState) => boolean): Promise<RemoteAccessState> {
  await expect.poll(() => {
    const state = stateOf(window.frames.filter(({ type }) => type === "remoteAccessSnapshot").at(-1));
    return state !== undefined && fits(state);
  }, { timeout: 60_000, interval: 50 }).toBe(true);
  return stateOf(window.frames.filter(({ type }) => type === "remoteAccessSnapshot").at(-1))!;
}
const change = (window: Peer, field: string, value: string | number | boolean): Promise<unknown> => window.request({ type: "changeAppSettings", changes: [{ path: ["remoteAccess", field], value }] });

it("pairs a phone from a window of the Host, and closes the port when remote access is turned off", async () => {
  const port = await freePort();
  host = await startRealHost({ env: { PICKY_HOST_APP_SETTINGS: "host" } });
  const window = await host.open();
  await window.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "appSettings", "remoteAccess"], profile: "desktop" });
  const origin = `http://127.0.0.1:${port}`;
  // Off until the user turns it on: nothing listens.
  expect(await until(window, () => true)).toMatchObject({ gateway: { kind: "stopped" }, isHubConnected: false, isRunByBackgroundHost: false });
  await change(window, "entrance", "localOnly");
  await change(window, "port", port);
  await expect(fetch(origin)).rejects.toThrow();

  await change(window, "enabled", true);
  expect(await until(window, (state) => state.isHubConnected)).toMatchObject({ gateway: { kind: "running", port }, localUrl: origin });
  expect(await (await fetch(`${origin}/api/reachability?nonce=0123456789abcdef0123456789abcdef`)).json()).toEqual({ picky: "gateway", nonce: "0123456789abcdef0123456789abcdef" });

  await window.request({ type: "startRemotePairing" });
  const { pairing } = await until(window, (state) => state.pairing.kind === "waiting");
  if (pairing.kind !== "waiting") throw new Error("no code");
  const { code } = pairing.session;
  const post = (path: string, body: unknown): Promise<Response> => fetch(`${origin}${path}`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
  const asked = await post("/api/pair", { code, deviceName: "Fold" });
  expect(asked.status).toBe(202);
  const { approval } = (await asked.json()) as { approval: { ticket: string; confirmCode: string } };
  const waiting = await until(window, (state) => state.pairing.kind === "approval");
  if (waiting.pairing.kind !== "approval") throw new Error("no request");
  expect(waiting.pairing.request).toMatchObject({ deviceName: "Fold", confirmCode: approval.confirmCode, ingress: "local" });
  expect(waiting.devices).toEqual([]);
  await window.request({ type: "decideRemotePairing", requestId: waiting.pairing.request.requestId, approve: true });
  const claimed = await post("/api/pair/wait", { ticket: approval.ticket });
  expect(claimed.headers.get("set-cookie")).toContain("picky_remote=");
  expect(await until(window, (state) => state.pairing.kind === "ended" && state.devices.length > 0)).toMatchObject({ pairing: { reason: "paired", deviceName: "Fold" }, devices: [{ name: "Fold" }] });

  await window.request({ type: "openRemoteInBrowser" });
  const link = (await window.waitFor((frame) => frame.type === "remoteAccessOpen", 0, 10_000)).url as string;
  expect(link.startsWith(`${origin}/api/local-open?token=`)).toBe(true);
  // The gateway writes the entry beside its answer to the phone, not before it.
  await expect.poll(async () => {
    const from = window.frames.length;
    await window.request({ type: "reloadRemoteActivity" });
    const listed = await window.waitFor((frame) => frame.type === "remoteAccessActivity" && frame.isLoading === false, from, 10_000);
    return (listed.entries as { action: string }[]).map(({ action }) => action);
  }, { timeout: 20_000 }).toContain("pair.success");

  // None of the secrets is in what the Host printed or in a log file.
  const hubToken = (await readFile(hostRemoteHubTokenPath(host.supportDir), "utf8")).trim();
  const logs = join(host.supportDir, "Logs");
  const printed = [host.output(), ...await Promise.all((await readdir(logs)).map((name) => readFile(join(logs, name), "utf8")))].join("\n");
  expect(printed).toContain("remote gateway started");
  for (const secret of [hubToken, code, code.replace("-", ""), approval.ticket, new URL(link).searchParams.get("token")!]) expect(printed.includes(secret)).toBe(false);

  await change(window, "enabled", false);
  await until(window, (state) => state.gateway.kind === "stopped" && !state.isHubConnected);
  await expect.poll(() => fetch(origin).then(() => "open", () => "closed"), { timeout: 10_000 }).toBe("closed");
}, 240_000);

// parity: P24-031, P24-010
it("takes the gateway along when the Host stops", async () => {
  const port = await freePort();
  host = await startRealHost({ env: { PICKY_HOST_APP_SETTINGS: "host" } });
  const window = await host.open();
  await window.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "appSettings", "remoteAccess"], profile: "desktop" });
  await change(window, "entrance", "localOnly");
  await change(window, "port", port);
  await change(window, "enabled", true);
  await until(window, (state) => state.isHubConnected);

  await host.terminate();
  // Its own exit, not the forced one of a Host that ran out of time with the gateway still up.
  expect(await host.exited).toEqual({ code: 0, signal: null });
  expect(host.output()).toContain("remote gateway stopped");
  await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow();
}, 240_000);

// parity: P24-013
it("keeps the computer awake while the gateway runs with \"Prevent sleep\" on, also in a Host that ends with its client", async () => {
  const port = await freePort();
  host = await startRealHost({ env: { PICKY_HOST_APP_SETTINGS: "host" } });
  const window = await host.open();
  await window.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "appSettings", "remoteAccess"], profile: "desktop" });
  const count = (line: string): number => host!.output().split(line).length - 1;
  await change(window, "entrance", "localOnly");
  await change(window, "port", port);
  await change(window, "enabled", true);
  await until(window, (state) => state.gateway.kind === "running");
  expect(count("sleep prevention held")).toBe(0);
  await change(window, "keepAwake", true);
  await expect.poll(() => count("sleep prevention held"), { timeout: 30_000 }).toBe(1);
  expect(count("sleep prevention released")).toBe(0);
  await change(window, "enabled", false);
  await expect.poll(() => count("sleep prevention released"), { timeout: 30_000 }).toBe(1);
}, 240_000);

it("leaves the hub's place to the Mac app in a background Host that the app started", async () => {
  const supportDir = await supportFolder();
  const port = await freePort();
  await mkdir(join(supportDir, "Settings"), { recursive: true });
  await writeFile(join(supportDir, "Settings", "settings.json"), JSON.stringify({ remoteAccess: { enabled: true, entrance: "localOnly", port } }));
  const running = await startHost(supportDir);
  await expect.poll(() => fetch(`http://127.0.0.1:${port}/api/reachability?nonce=0123456789abcdef0123456789abcdef`).then(({ status }) => status, () => 0), { timeout: 60_000 }).toBe(200);

  // Nobody has taken the app's place meanwhile; a Host that drives remote access connects within a moment.
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect(await readFile(join(supportDir, "Logs", "gateway.stdout.log"), "utf8")).not.toContain("hub connected");

  const hub = new WebSocket(`ws://127.0.0.1:${port}/hub`, { headers: { Authorization: `Bearer ${(await readFile(hostRemoteHubTokenPath(supportDir), "utf8")).trim()}` } });
  const spoke = new Promise<void>((resolve, reject) => { hub.once("message", () => resolve()); hub.once("error", reject); });
  let closed = 0;
  hub.on("close", (code) => { closed = code; });
  const app = await open(running, supportDir);
  try {
    await spoke;
    await app.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "remoteAccess"], profile: "desktop" });
    expect(await app.requestRaw({ type: "getRemoteAccess" })).toMatchObject({ type: "error", code: "remoteAccessNotRegistered" });
    // Longer than a Host that wanted to be the hub would take to come back after it was replaced.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(closed).toBe(0);
    expect(app.frames.filter(({ type }) => type.startsWith("remote"))).toEqual([]);
  } finally {
    hub.terminate();
  }
}, 240_000);
