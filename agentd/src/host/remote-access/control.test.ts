/**
 * Remote access driven by the Host. The cases are those of `PickyTests/PickyRemoteHubTests.swift` (`PickyRemoteAccessControllerTests`), ported one by one;
 * what the app alone draws or opens is left out.
 */
import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { GatewayToHubMessage, HubDevice } from "../../remote/hub-protocol.js";
import { ControlHarness, FakeWindow, servedAt, settled, type HarnessOptions, type SettingsPart } from "./__tests__/control-harness.js";
import type { ReachabilityCheck } from "./reachability.js";
import { TailscaleError } from "./tailscale.js";

const made: ControlHarness[] = [];
afterEach(() => { for (const harness of made.splice(0)) harness.dispose(); });
function make(settings?: SettingsPart, options?: HarnessOptions): ControlHarness {
  const harness = new ControlHarness(settings, options);
  made.push(harness);
  return harness;
}
async function connected(settings: SettingsPart = CUSTOM, options?: HarnessOptions): Promise<ControlHarness> {
  const harness = make(settings, options);
  await harness.connect();
  return harness;
}

const CUSTOM: SettingsPart = { enabled: true, entrance: "cloudflare", cloudflareMode: "custom", cloudflareURL: "https://picky.example.com" };
const TEMPORARY: SettingsPart = { enabled: true, entrance: "cloudflare", cloudflareMode: "quick" };
const TAILSCALE: SettingsPart = { enabled: true, entrance: "tailscale" };
const EXPIRES = "2033-05-18T03:33:20.000Z";
const pairing: GatewayToHubMessage = { type: "gateway.pairing", code: "K7QM-4XTR", expiresAt: EXPIRES, url: "https://picky.example.com/#pair=K7QM4XTR" };
const approval = (requestId = "pairreq_1", contested?: true): GatewayToHubMessage => ({
  type: "gateway.pairing.approval", requestId, deviceName: "Galaxy Z Fold", browser: "Chrome", ingress: "tailscale", clientIp: "100.101.102.103", confirmCode: "47", expiresAt: EXPIRES, ...(contested ? { contested } : {}),
});
const device = (id: string, part: Partial<HubDevice> = {}): HubDevice => ({ id, name: "iPhone", createdAt: EXPIRES, online: false, pushEnabled: false, ...part });
const locked: GatewayToHubMessage = { type: "gateway.remoteLock", locked: true, lockedAt: EXPIRES, by: { kind: "device", deviceId: "d1", deviceName: "Galaxy Z Fold", ingress: "tailscale", ip: "100.101.4.22" } };

describe("the gateway and its socket", () => {
  // parity: P24-001, P24-002
  it("does nothing until the user turns remote access on, and connects once the gateway listens", async () => {
    const harness = make({ entrance: "tailscale" });
    harness.tailscale.installed = true;
    await settled();
    expect(harness.hub.connections).toEqual([]);
    expect(harness.tailscale.calls).toEqual([]);

    harness.apply({ enabled: true });
    expect(harness.polls).toBe(1);
    harness.gateway({ state: "starting", port: 17_640 });
    expect(harness.state.gateway).toEqual({ kind: "starting" });
    expect(harness.hub.connections).toEqual([]);
    harness.gateway({ state: "running", port: 17_640 });
    expect(harness.hub.connections).toEqual([{ url: "ws://127.0.0.1:17640/hub", token: "hub-token" }]);
    expect(harness.state.gateway).toEqual({ kind: "running", port: 17_640 });
  });

  // parity: P24-021, P24-025
  // Not as on the Mac (contracts/windows-parity/differences.jsonl): P24-024
  it("tells every new connection everything again, and a rename only when there is one", async () => {
    const harness = await connected();
    expect(harness.hub.types()).toEqual(["hub.hello", "hub.config", "hub.messenger.config", "hub.config"]);
    expect(harness.hub.last("hub.hello")).toEqual({ type: "hub.hello", protocolVersion: 3, appVersion: "1.2.3", macName: "Test PC", features: ["pairingApproval", "remoteLock"] });
    expect(harness.hub.last("hub.config")).toMatchObject({ publicUrl: "https://picky.example.com", dictation: { available: false }, mainAgentDisplayName: "Nori" });

    await harness.control.refreshAgentName();
    expect(harness.hub.sent).toHaveLength(4);
    harness.hub.setConnected(false);
    harness.agentName = "Momo";
    harness.hub.setConnected(true);
    await settled();
    expect(harness.hub.types().slice(4, 7)).toEqual(["hub.hello", "hub.config", "hub.messenger.config"]);
    expect(harness.hub.last("hub.config")?.mainAgentDisplayName).toBe("Momo");
  });

  // parity: P24-003
  it("drops the socket and what the old gateway said when a new one takes its place", async () => {
    const harness = await connected();
    harness.say({ type: "gateway.devices", devices: [device("d1")] });
    harness.apply({ port: 17_650 });
    harness.gateway({ state: "stopped" });
    expect(harness.hub.isConnected).toBe(false);
    expect(harness.state).toMatchObject({ isHubConnected: false, devices: [], pairing: { kind: "idle" }, localUrl: "http://127.0.0.1:17650" });
    harness.gateway({ state: "running", port: 17_650 });
    expect(harness.hub.connections.at(-1)?.url).toBe("ws://127.0.0.1:17650/hub");
  });

  it("keeps the connection for a change the gateway can be told", async () => {
    const harness = await connected();
    harness.apply({ cloudflareURL: "https://other.example.com" });
    expect(harness.hub.disconnects).toBe(0);
    expect(harness.hub.last("hub.config")?.publicUrl).toBe("https://other.example.com");
  });

  // parity: P24-007
  it("names what stopped the gateway, and starts it again only while something needs it", async () => {
    const harness = await connected();
    harness.gateway({ state: "failed", port: 17_640, reason: "exited", exitStatus: 9 });
    expect(harness.state.gateway).toEqual({ kind: "failed", reason: "exited", port: 17_640, exitStatus: 9 });
    await harness.run("restartRemoteGateway");
    expect(harness.gatewayRestarts).toBe(1);
    harness.apply({ enabled: false });
    await harness.run("restartRemoteGateway");
    expect(harness.gatewayRestarts).toBe(1);
  });

  // parity: P24-012
  it("says when the gateway is of another build, until another one runs", async () => {
    const harness = await connected();
    harness.say({ type: "gateway.hello", protocolVersion: 99, version: "9.9.9", port: 17_640 });
    expect(harness.state.gateway).toEqual({ kind: "failed", reason: "protocolMismatch" });
    harness.tunnel({ state: "starting" });
    expect(harness.state.gateway.kind).toBe("failed");
    expect(harness.hub.connections).toHaveLength(1);
    harness.gateway({ state: "starting", port: 17_640 });
    expect(harness.state.gateway).toEqual({ kind: "starting" });
  });

  // parity: P24-037, P24-040
  it("runs what a phone asks of the main agent, tells the windows first, and answers with the failure's code", async () => {
    const harness = await connected();
    harness.say({ type: "gateway.request", requestId: "r1", deviceId: "d1", request: { type: "main.send", text: "hello" } });
    harness.say({ type: "gateway.request", requestId: "r2", request: { type: "main.abort" } });
    await settled();
    expect(harness.window.inputs).toEqual([{ contextId: "context-1", text: "hello" }]);
    expect(harness.hub.sent.filter(({ type }) => type === "hub.response")).toEqual([
      { type: "hub.response", requestId: "r1", ok: true },
      { type: "hub.response", requestId: "r2", ok: false, error: { code: "macOffline", message: "Nothing to stop." } },
    ]);
  });
});

describe("the windows", () => {
  // parity: P24-078
  it("get the state at once and after a change, and the one that asked gets an answer even when nothing changed", async () => {
    const harness = await connected();
    const second = new FakeWindow();
    harness.control.attach(second);
    expect(second.states).toHaveLength(1);
    const before = harness.window.states.length;
    await harness.run("getRemoteAccess");
    expect(harness.window.states).toHaveLength(before + 1);
    expect(second.states).toHaveLength(1);

    // Two messages of the gateway in one go are one change.
    harness.say({ type: "gateway.devices", devices: [device("d1", { online: true, local: true, lastSeenAt: EXPIRES, lastIp: "127.0.0.1", lastIngress: "local", autoRevokeAt: EXPIRES })] });
    harness.say(pairing);
    await settled();
    expect(second.states).toHaveLength(2);
    const time = Date.parse(EXPIRES);
    expect(second.states.at(-1)?.devices).toEqual([{ id: "d1", name: "iPhone", isLocal: true, isOnline: true, pushEnabled: false, createdAt: time, lastSeenAt: time, lastIp: "127.0.0.1", lastIngress: "local", autoRevokeAt: time }]);
    harness.control.detach(second);
    harness.say({ type: "gateway.devices", devices: [] });
    await settled();
    expect(second.states).toHaveLength(2);
  });

  // parity: P24-065, P24-066
  it("open only the browser link they asked for, only in the window that asked, and only on this computer", async () => {
    const link = "http://127.0.0.1:17640/api/local-open?token=abc";
    const harness = make(CUSTOM);
    await harness.run("openRemoteInBrowser");
    await harness.connect();
    const other = new FakeWindow();
    harness.control.attach(other);
    harness.say({ type: "gateway.localOpen", url: link });
    await harness.run("openRemoteInBrowser");
    await harness.run("openRemoteInBrowser", {}, other);
    expect(harness.hub.types().filter((type) => type === "hub.localOpen.start")).toHaveLength(1);
    expect(harness.state.isOpeningBrowser).toBe(true);
    harness.say({ type: "gateway.localOpen", url: link });
    expect(harness.window.opened).toEqual([{ target: "browser", url: link }]);
    expect(other.opened).toEqual([]);

    for (const url of ["https://evil.example/api/local-open?token=abc", "http://127.0.0.1.evil.example/x", "http://127.0.0.1@evil.example/x"]) {
      await harness.run("openRemoteInBrowser");
      harness.say({ type: "gateway.localOpen", url });
    }
    expect(harness.window.opened).toHaveLength(1);

    // Nobody answers: the button comes back.
    await harness.run("openRemoteInBrowser");
    await expect.poll(() => harness.state.isOpeningBrowser).toBe(false);
  });

  it("never hold a one-time browser link in the state", async () => {
    const harness = await connected();
    await harness.run("openRemoteInBrowser");
    harness.say({ type: "gateway.localOpen", url: "http://127.0.0.1:17640/api/local-open?token=one-time" });
    await settled();
    expect(JSON.stringify(harness.window.states)).not.toContain("one-time");
    expect(JSON.stringify(harness.window.states)).not.toContain("hub-token");
  });
});

describe("pairing", () => {
  const withCode = async (): Promise<ControlHarness> => {
    const harness = await connected();
    await harness.run("startRemotePairing");
    harness.say(pairing);
    return harness;
  };
  const starts = (harness: ControlHarness): number => harness.hub.types().filter((type) => type === "hub.pairing.start").length;

  // parity: P24-074, P24-079, P24-068
  it("shows the code, then who came in, and the devices", async () => {
    const harness = await withCode();
    expect(harness.state.pairing).toEqual({ kind: "waiting", session: { code: "K7QM-4XTR", expiresAt: Date.parse(EXPIRES), url: "https://picky.example.com/#pair=K7QM4XTR" } });
    harness.say({ type: "gateway.pairing.ended", reason: "paired", deviceName: "iPhone" });
    expect(harness.state.pairing).toEqual({ kind: "ended", reason: "paired", deviceName: "iPhone" });
    await harness.run("closeRemotePairing");
    expect(harness.state.pairing).toEqual({ kind: "idle" });
    expect(harness.hub.types()).not.toContain("hub.pairing.cancel");

    await harness.run("revokeRemoteDevice", { deviceId: "d1" });
    expect(harness.hub.sent.at(-1)).toEqual({ type: "hub.devices.revoke", deviceId: "d1" });
    await harness.run("renameRemoteDevice", { deviceId: "d2", name: "  " });
    expect(harness.hub.sent.at(-1)?.type).toBe("hub.devices.revoke");
    await harness.run("renameRemoteDevice", { deviceId: "d2", name: " Fold " });
    expect(harness.hub.sent.at(-1)).toEqual({ type: "hub.devices.rename", deviceId: "d2", name: "Fold" });
  });

  // parity: P24-071
  it("asks before a device comes in, and sends one answer", async () => {
    const harness = await withCode();
    harness.say(approval());
    expect(harness.state.pairing).toEqual({
      kind: "approval",
      request: { requestId: "pairreq_1", deviceName: "Galaxy Z Fold", browser: "Chrome", ingress: "tailscale", ip: "100.101.102.103", confirmCode: "47", expiresAt: Date.parse(EXPIRES), isContested: false },
    });
    expect(harness.window.attention).toEqual([{ kind: "pairingRequested", deviceName: "Galaxy Z Fold", confirmCode: "47" }]);
    await harness.run("decideRemotePairing", { requestId: "pairreq_1", approve: true });
    await harness.run("decideRemotePairing", { requestId: "pairreq_1", approve: true });
    expect(harness.hub.sent.filter(({ type }) => type === "hub.pairing.decision")).toEqual([{ type: "hub.pairing.decision", requestId: "pairreq_1", approve: true }]);
    expect(harness.state.pairing).toEqual({ kind: "connecting", deviceName: "Galaxy Z Fold" });
    expect(harness.window.attention.at(-1)).toEqual({ kind: "pairingSettled" });
  });

  it("does not let an answer to one request connect another", async () => {
    const harness = await withCode();
    harness.say(approval("pairreq_2"));
    await harness.run("decideRemotePairing", { requestId: "pairreq_1", approve: true });
    expect(harness.hub.types()).not.toContain("hub.pairing.decision");
    expect(harness.state.pairing.kind).toBe("approval");
  });

  // parity: P24-072
  it.each(["rejected", "approvalExpired", "withdrawn", "unclaimed"] as const)("follows a request that ended as %s with a new code and the reason", async (reason) => {
    const harness = await withCode();
    harness.say(approval());
    if (reason === "unclaimed" || reason === "rejected") await harness.run("decideRemotePairing", { requestId: "pairreq_1", approve: reason === "unclaimed" });
    const before = starts(harness);
    harness.say({ type: "gateway.pairing.ended", reason, deviceName: "Galaxy Z Fold" });
    expect(starts(harness)).toBe(before + 1);
    harness.say({ ...pairing, code: "R2DW-9PLK" });
    expect(harness.state).toMatchObject({ pairing: { kind: "waiting", session: { code: "R2DW-9PLK" } }, pairingNotice: reason });
    await harness.run("startRemotePairing");
    expect(harness.state.pairingNotice).toBeUndefined();
  });

  // parity: P24-073
  it("marks the request on screen when its code comes back, and shows no other", async () => {
    const harness = await withCode();
    harness.say(approval());
    harness.say(approval("pairreq_1", true));
    harness.say(approval("pairreq_1", true));
    expect(harness.state.pairing).toMatchObject({ request: { isContested: true } });
    expect(harness.window.attention.filter(({ kind }) => kind === "pairingRequested")).toHaveLength(2);
    harness.say(approval("pairreq_other"));
    expect(harness.state.pairing).toMatchObject({ request: { requestId: "pairreq_1" } });
  });

  // parity: P24-075
  it("gives up what is still open when the sheet closes, but not a device that is coming in", async () => {
    const harness = await withCode();
    harness.say(approval());
    await harness.run("decideRemotePairing", { requestId: "pairreq_1", approve: true });
    await harness.run("closeRemotePairing");
    expect(harness.hub.types()).not.toContain("hub.pairing.cancel");
    expect(harness.state.pairing).toEqual({ kind: "idle" });

    await harness.run("startRemotePairing");
    harness.say(pairing);
    harness.say(approval("pairreq_2"));
    harness.say({ type: "gateway.pairing.ended", reason: "rejected" });
    // The new code is on its way: it is given up too.
    await harness.run("closeRemotePairing");
    expect(harness.hub.sent.at(-1)).toEqual({ type: "hub.pairing.cancel" });
    harness.say(approval("pairreq_late"));
    expect(harness.state.pairing).toEqual({ kind: "idle" });

    await harness.run("startRemotePairing");
    harness.say(pairing);
    harness.say(approval("pairreq_3"));
    harness.hub.setConnected(false);
    expect(harness.state.pairing).toEqual({ kind: "ended", reason: "cancelled" });
  });
});

describe("the emergency lock", () => {
  // parity: P24-080, P24-083
  it("shows who locked it, tells the windows, and is lifted once from here", async () => {
    const harness = await connected();
    harness.say({ type: "gateway.remoteLock", locked: false });
    harness.say(locked);
    const by = { kind: "device", name: "Galaxy Z Fold", ingress: "tailscale", ip: "100.101.4.22" };
    expect(harness.state.lock).toEqual({ isLocked: true, lockedAt: Date.parse(EXPIRES), by, isUnreadable: false, isUnsaved: false });
    expect(harness.window.attention).toEqual([{ kind: "locked", by }]);

    await harness.run("releaseRemoteLock");
    expect(harness.hub.sent.at(-1)).toEqual({ type: "hub.remoteLock.release" });
    expect(harness.state.isReleasing).toBe(true);
    harness.say({ type: "gateway.remoteLock", locked: false, unsaved: true });
    expect(harness.state).toMatchObject({ isReleasing: false, releaseUnsaved: true });
    expect(harness.state.lock).toBeUndefined();
    expect(harness.window.attention.at(-1)).toEqual({ kind: "unlocked" });
    await harness.run("releaseRemoteLock");
    expect(harness.hub.types().filter((type) => type === "hub.remoteLock.release")).toHaveLength(1);
    harness.say({ type: "gateway.remoteLock", locked: false });
    expect(harness.state.releaseUnsaved).toBe(false);
  });

  // Not as on the Mac (contracts/windows-parity/differences.jsonl): P24-084
  it("only marks the page for a lock found on connecting, and takes the mark away with the connection", async () => {
    const harness = await connected();
    harness.say({ type: "gateway.remoteLock", locked: true, unreadable: true, unsaved: true });
    expect(harness.state.lock).toEqual({ isLocked: true, isUnreadable: true, isUnsaved: true });
    expect(harness.window.attention).toEqual([]);
    harness.hub.setConnected(false);
    expect(harness.state.lock).toBeUndefined();
    await harness.run("releaseRemoteLock");
    expect(harness.hub.types()).not.toContain("hub.remoteLock.release");
  });

  it("ends the pairing on screen", async () => {
    const harness = await connected();
    await harness.run("startRemotePairing");
    harness.say(pairing);
    harness.say(approval());
    harness.say(locked);
    expect(harness.state.pairing).toEqual({ kind: "ended", reason: "cancelled" });
  });
});

describe("the temporary address", () => {
  const url = "https://calm-river.trycloudflare.com";

  it("is the phones' address while the tunnel runs, and the gateway hears it", async () => {
    const harness = await connected(TEMPORARY);
    expect(harness.state.publicUrl).toBeUndefined();
    harness.tunnel({ state: "running", url });
    expect(harness.state).toMatchObject({ publicUrl: url, quickTunnel: { state: { kind: "running", url } } });
    expect(harness.hub.last("hub.config")?.publicUrl).toBe(url);
    harness.tunnel({ state: "failed", message: "no route", exitStatus: 1 });
    expect(harness.state.quickTunnel.state).toEqual({ kind: "failed", message: "no route", exitStatus: 1 });
    expect(harness.hub.last("hub.config")?.publicUrl).toBeUndefined();
  });

  // parity: P24-053
  it("says that phones have to pair again only while one holds the old address", async () => {
    const harness = await connected(TEMPORARY, { rememberedAddress: "https://old-words.trycloudflare.com" });
    harness.tunnel({ state: "running", url });
    expect(harness.address).toBe(url);
    expect(harness.state.quickTunnel.addressChanged).toBe(false);
    harness.say({ type: "gateway.devices", devices: [device("d1")] });
    expect(harness.state.quickTunnel.addressChanged).toBe(true);
    harness.say({ type: "gateway.pairing.ended", reason: "paired" });
    expect(harness.state.quickTunnel.addressChanged).toBe(false);
    // The same address again is no change; a new one can be closed by hand.
    harness.tunnel({ state: "starting" });
    harness.tunnel({ state: "running", url });
    expect(harness.state.quickTunnel.addressChanged).toBe(false);
    harness.tunnel({ state: "running", url: "https://third.trycloudflare.com" });
    expect(harness.state.quickTunnel.addressChanged).toBe(true);
    await harness.run("dismissQuickTunnelChange");
    expect(harness.state.quickTunnel.addressChanged).toBe(false);
  });

  /** Checks the test answers one by one. */
  function checks(): { run: ReachabilityCheck; asked: string[]; answer: (result: Awaited<ReturnType<ReachabilityCheck>>) => Promise<void> } {
    const asked: string[] = [];
    let resolve: ((result: Awaited<ReturnType<ReachabilityCheck>>) => void) | undefined;
    return { asked, run: (address) => { asked.push(address); return new Promise((done) => { resolve = done; }); }, answer: async (result) => { resolve?.(result); await settled(); } };
  }

  // parity: P24-059
  it("is checked once, and only while the gateway behind it runs", async () => {
    const check = checks();
    const harness = make(TEMPORARY, { checkReachability: check.run });
    harness.tunnel({ state: "running", url });
    expect(check.asked).toEqual([]);
    await harness.connect();
    expect(check.asked).toEqual([url]);
    await check.answer({ kind: "reachable" });
    harness.gateway({ state: "starting", port: 17_640 });
    harness.gateway({ state: "running", port: 17_640 });
    expect(check.asked).toHaveLength(1);

    // A check cut off by the gateway leaves nothing known.
    harness.tunnel({ state: "running", url: "https://second.trycloudflare.com" });
    harness.gateway({ state: "starting", port: 17_640 });
    harness.gateway({ state: "running", port: 17_640 });
    expect(check.asked).toHaveLength(3);
  });

  // parity: P24-057
  it("is not offered while a stranger answers there, and a new one is only the user's to ask for", async () => {
    const check = checks();
    const harness = await connected(TEMPORARY, { checkReachability: check.run });
    harness.tunnel({ state: "running", url });
    expect(harness.state.quickTunnel.strangerStatus).toBeUndefined();
    await harness.run("recheckQuickTunnel");
    expect(check.asked).toHaveLength(1);
    await check.answer({ kind: "unreachable", status: 404 });
    expect(harness.state.quickTunnel).toMatchObject({ strangerStatus: 404, isRechecking: false });

    await harness.run("recheckQuickTunnel");
    await harness.run("recheckQuickTunnel");
    expect(check.asked).toHaveLength(2);
    // It stays out of reach until the answer is in.
    expect(harness.state.quickTunnel).toMatchObject({ strangerStatus: 404, isRechecking: true });
    await check.answer({ kind: "unknown" });
    expect(harness.state.quickTunnel).toMatchObject({ isRechecking: false });
    expect(harness.state.quickTunnel.strangerStatus).toBeUndefined();
    harness.control.noteWake();
    expect(check.asked).toHaveLength(2);
    expect(harness.tunnelRestarts).toBe(0);
    await harness.run("restartQuickTunnel");
    expect(harness.tunnelRestarts).toBe(1);
  });

  it("is checked again after a sleep that cut the check off or followed a stranger's answer", async () => {
    const check = checks();
    const harness = await connected(TEMPORARY, { checkReachability: check.run });
    harness.tunnel({ state: "running", url });
    harness.control.noteWake();
    expect(check.asked).toHaveLength(2);
    await check.answer({ kind: "unreachable", status: 530 });
    harness.control.noteWake();
    expect(check.asked).toHaveLength(3);
  });

  // parity: P24-050
  it("looks for cloudflared again when the page comes back, and leaves a running tunnel alone", async () => {
    const harness = await connected(TEMPORARY);
    harness.tunnel({ state: "notInstalled" });
    await harness.run("recheckRemoteTools");
    expect(harness.tunnelRestarts).toBe(1);
    harness.tunnel({ state: "running", url });
    await harness.run("recheckRemoteTools");
    expect(harness.tunnelRestarts).toBe(1);
  });
});

describe("the phones' address", () => {
  // parity: P19-222, P24-067
  it("is the tailnet name, the temporary address, or the user's own, and there is none for this computer only", async () => {
    const harness = make({ ...CUSTOM, cloudflareURL: "picky.example.com/", port: 17_641 });
    expect(harness.state).toMatchObject({ publicUrl: "https://picky.example.com", localUrl: "http://127.0.0.1:17641" });
    harness.tunnel({ state: "running", url: "https://calm-river.trycloudflare.com" });
    harness.apply(TEMPORARY);
    expect(harness.state.publicUrl).toBe("https://calm-river.trycloudflare.com");
    harness.tailscale.installed = true;
    harness.apply(TAILSCALE);
    expect(harness.state.publicUrl).toBeUndefined();
    await settled();
    expect(harness.state.publicUrl).toBe("https://mac.tailnet-1234.ts.net");
    harness.apply({ entrance: "localOnly" });
    expect(harness.state.publicUrl).toBeUndefined();
    expect(harness.state.localUrl).toBe("http://127.0.0.1:17641");
  });
});

describe("Tailscale", () => {
  // parity: P24-060, P24-061
  it("says the next step after an install, and gives an address only when signed in", async () => {
    const harness = await connected(TAILSCALE);
    expect(harness.state.tailscale).toMatchObject({ setup: "notInstalled", canOpenApp: false });
    await harness.run("openTailscaleDownload");
    expect(harness.window.opened[0]).toMatchObject({ target: "tailscaleDownload", url: expect.stringMatching(/^https:\/\/tailscale\.com\/download\//) as string });

    Object.assign(harness.tailscale, { installed: true, app: true, status: '{"BackendState":"NeedsLogin","Self":{"DNSName":"mac.tailnet-1234.ts.net."}}' });
    await harness.run("recheckRemoteTools");
    await settled();
    expect(harness.state.tailscale).toMatchObject({ setup: "notConnected", canOpenApp: true });
    expect(harness.state.publicUrl).toBeUndefined();
    await harness.run("openTailscaleApp");
    expect(harness.tailscale.appsOpened).toBe(1);

    harness.tailscale.status = '{"BackendState":"Running","Self":{"DNSName":"mac.tailnet-1234.ts.net."}}';
    await harness.run("recheckTailscale");
    await settled();
    expect(harness.state).toMatchObject({ publicUrl: "https://mac.tailnet-1234.ts.net", tailscale: { setup: "connected", name: "mac.tailnet-1234.ts.net" } });
    expect(harness.hub.last("hub.config")?.publicUrl).toBe("https://mac.tailnet-1234.ts.net");
  });

  // parity: P24-063
  it("shows what the program printed when that is no status", async () => {
    const harness = make(TAILSCALE);
    Object.assign(harness.tailscale, { installed: true, status: "The Tailscale GUI failed to start" });
    await harness.run("recheckTailscale");
    await settled();
    expect(harness.state.tailscale).toMatchObject({ setup: "notConnected", error: { code: "commandFailed", message: "The Tailscale GUI failed to start" } });
  });

  // parity: P24-062
  it("keeps the words of a Serve that failed, with the link in them", async () => {
    const harness = make(TAILSCALE);
    Object.assign(harness.tailscale, { installed: true, failing: ["serve --bg"], failure: new TailscaleError({ code: "commandFailed", message: "Enable HTTPS: https://login.tailscale.com/x" }) });
    await harness.run("setTailscaleServe", { enabled: true });
    expect(harness.state.tailscale.isBusy).toBe(true);
    await settled();
    expect(harness.state.tailscale).toMatchObject({ isBusy: false, error: { code: "commandFailed", message: "Enable HTTPS: https://login.tailscale.com/x" } });
  });

  /** A computer on which Picky turned Serve on. */
  async function serving(): Promise<ControlHarness> {
    const harness = make(TAILSCALE);
    harness.tailscale.installed = true;
    await harness.run("setTailscaleServe", { enabled: true });
    await settled();
    expect(harness.state.tailscale.isServing).toBe(true);
    expect(harness.tailscale.stops).toBe(0);
    return harness;
  }
  /** The next Host on the same computer, with another entrance. */
  async function restarted(harness: ControlHarness): Promise<ControlHarness> {
    const next = make(TEMPORARY, { directory: harness.directory, tailscale: harness.tailscale });
    await settled();
    return next;
  }

  // parity: P24-064
  it.each<[string, SettingsPart]>([["another entrance", TEMPORARY], ["remote access off", { enabled: false }]])("takes its own Serve away with %s", async (_name, change) => {
    const harness = await serving();
    harness.apply(change);
    await settled();
    expect(harness.tailscale.stops).toBe(1);
    expect(harness.state.tailscale.isServing).toBe(false);
  });

  it("keeps Serve when the user comes back before it is gone", async () => {
    const harness = await serving();
    harness.apply(TEMPORARY);
    harness.apply(TAILSCALE);
    await settled();
    expect(harness.tailscale.stops).toBe(0);
  });

  it.each(["offline", "noName", "statusFails", "serveFails", "unreadable", "notInstalled"] as const)("takes it away after a restart when Tailscale could not be asked (%s), unless it changed meanwhile", async (failure) => {
    for (const isChanged of [false, true]) {
      const harness = await serving();
      const { tailscale } = harness;
      const { status } = tailscale;
      if (failure === "offline") tailscale.status = '{"BackendState":"Stopped"}';
      if (failure === "noName") tailscale.status = '{"BackendState":"Running"}';
      if (failure === "statusFails") tailscale.failing = ["status"];
      if (failure === "serveFails") tailscale.failing = ["serve status"];
      if (failure === "unreadable") tailscale.serve = "not json";
      if (failure === "notInstalled") tailscale.installed = false;
      await harness.run("recheckTailscale");
      await settled();
      harness.apply(TEMPORARY);
      await settled();
      expect(tailscale.stops).toBe(0);

      Object.assign(tailscale, { status, failing: [], installed: true, serve: isChanged ? servedAt(17_640).replace("127.0.0.1", "[::1]") : servedAt(17_640) });
      await restarted(harness);
      expect(tailscale.stops).toBe(isChanged ? 0 : 1);
      // A changed entry used the receipt up: the same configuration made again by hand is not Picky's.
      tailscale.serve = servedAt(17_640);
      await restarted(harness);
      expect(tailscale.stops).toBe(isChanged ? 0 : 1);
    }
  });

  it.each<[string, string, string]>([
    ["an IPv6 address", "127.0.0.1", "[::1]"], ["a path", '"/"', '"/custom"'], ["https", "http:", "https:"], ["localhost", "127.0.0.1", "localhost"], ["a proxied path", "17640", "17640/custom"],
    ["another port", "17640", "9999"], ["another handler", '"/":', '"/files":{"Path":"/srv"},"/":'], ["an unknown key", '"Proxy":', '"Other":true,"Proxy":'],
  ])("never touches a Serve that was changed to %s, now or later", async (_name, from, to) => {
    const harness = await serving();
    harness.tailscale.serve = servedAt(17_640).replace(from, to);
    harness.apply(TEMPORARY);
    await settled();
    harness.tailscale.serve = servedAt(17_640);
    await restarted(harness);
    expect(harness.tailscale.stops).toBe(0);
  });

  it.each(["made by hand", "there before", "failed to start"])("never adopts a Serve that was %s, but turns it off when told to", async (scenario) => {
    const harness = make(TAILSCALE);
    const { tailscale } = harness;
    Object.assign(tailscale, { installed: true, serve: scenario === "failed to start" ? "{}" : servedAt(17_640), failing: scenario === "failed to start" ? ["serve --bg"] : [] });
    if (scenario !== "made by hand") await harness.run("setTailscaleServe", { enabled: true });
    await settled();
    harness.apply(TEMPORARY);
    await settled();
    const next = await restarted(harness);
    expect(tailscale.stops).toBe(0);
    next.apply(TAILSCALE);
    await next.run("setTailscaleServe", { enabled: false });
    await settled();
    expect(tailscale.stops).toBe(1);
  });

  it("leaves Serve alone when the receipt is damaged", async () => {
    const harness = await serving();
    writeFileSync(`${harness.directory}/tailscale-serve-owner.json`, "{");
    harness.apply(TEMPORARY);
    await settled();
    expect(harness.tailscale.stops).toBe(0);
  });
});

