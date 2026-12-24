/**
 * The whole path a phone takes, over real sockets: pair, open the WebSocket,
 * open a room, send a message into a mock-runtime agentd, and get revoked.
 *
 * Everything is throwaway: a Host (mock runtime, free ports) with its own temp
 * support directory, a gateway on an ephemeral port with its own data
 * directory, and the stand-in hub. It never touches the user's Picky (17631 /
 * 17640) or `~/Library/Application Support/Picky`.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import { MAIN_ROOM_ID, REMOTE_OPENING_PARAM, REMOTE_PROTOCOL_VERSION } from "../remote/constants.js";
import { HUB_PROTOCOL_VERSION } from "../remote/hub-protocol.js";
import { parseGatewayConfig } from "./config.js";
import { ROOM_REBUILD_DEBOUNCE_MS } from "./core.js";
import { GatewayServer } from "./server.js";
import { startDevHost, type DevHost } from "./dev/host-process.js";
import { StandInHub } from "./dev/stand-in-hub.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const hubToken = randomBytes(24).toString("base64url");
const daemonToken = randomBytes(24).toString("base64url");
/** The build the served PWA names in its index.html, as web/phone/build.mjs writes it. */
const servedWebBuild = "e2e0b1d0";

let host: DevHost;
let gateway: GatewayServer;
let hub: StandInHub;
let daemonSupportDir: string;
let gatewaySupportDir: string;
let port = 0;
let origin = "";
let seededSessionId = "";

/** Shared across the ordered steps below: pairing hands the cookie to the socket. */
let cookie = "";

beforeAll(async () => {
  daemonSupportDir = await mkdtemp(join(tmpdir(), "picky-e2e-agentd-"));
  gatewaySupportDir = await mkdtemp(join(tmpdir(), "picky-e2e-gateway-"));
  await mkdir(join(gatewaySupportDir, "web"));
  await writeFile(
    join(gatewaySupportDir, "web", "index.html"),
    `<!doctype html><html><head><meta name="picky-build" content="${servedWebBuild}"></head><body></body></html>`,
  );

  host = await startDevHost({
    packageRoot,
    token: daemonToken,
    supportDir: daemonSupportDir,
    hostPort: 0,
    cwd: daemonSupportDir,
  });

  gateway = new GatewayServer({
    config: parseGatewayConfig({
      env: {
        PICKY_GATEWAY_PORT: "0",
        PICKY_GATEWAY_HUB_TOKEN: hubToken,
        PICKY_APP_SUPPORT_DIR: gatewaySupportDir,
        PICKY_GATEWAY_WEB_ROOT: join(gatewaySupportDir, "web"),
      },
      entryDir: join(packageRoot, "dist", "gateway"),
    }),
  });
  port = await gateway.start();
  origin = `http://127.0.0.1:${port}`;

  hub = new StandInHub({
    gatewayUrl: `ws://127.0.0.1:${port}`,
    hubToken,
    host,
    daemonToken,
    cwd: daemonSupportDir,
    print: () => {},
  });
  await hub.start();
  await until(() => gateway.core.hub.connected, "the stand-in hub did not connect");

  await hub.seed(["원격 E2E 테스트용 Pickle이에요"]);
  await until(() => gateway.core.rooms().rooms.some((room) => room.kind === "pickle"), "no Pickle reached the room list");
  seededSessionId = gateway.core.rooms().rooms.find((room) => room.kind === "pickle")?.id ?? "";
  // Settle the seeded turn; the Pickle's own daemon then marks it unread.
  await hub.settle(seededSessionId);
  await until(() => gateway.core.rooms().rooms.some((room) => room.id === seededSessionId && room.unread), "the seeded Pickle's daemon never marked it unread");
}, 120_000);

afterAll(async () => {
  hub?.stop();
  await gateway?.stop();
  await host?.stop();
  await rm(daemonSupportDir, { recursive: true, force: true }).catch(() => {});
  await rm(gatewaySupportDir, { recursive: true, force: true }).catch(() => {});
});

describe("a phone from pairing to revocation", () => {
  it("seeded a Pickle through the hub and the mock daemon", () => {
    expect(seededSessionId).not.toBe("");
    expect(gateway.core.session(seededSessionId)?.id).toBe(seededSessionId);
  });

  it("refuses a cross-origin pairing request before it even looks at the code", async () => {
    const response = await fetch(`${origin}/api/pair`, {
      method: "POST",
      headers: { "content-type": "application/json", Origin: "http://evil.example" },
      body: JSON.stringify({ code: "AAAA-AAAA", deviceName: "Attacker" }),
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refuses a wrong code and hands out no cookie", async () => {
    hub.startPairing();
    await until(() => gateway.core.pairing.current() !== undefined, "no pairing code was issued");
    const response = await pair("ZZZZ-ZZZZ");
    expect(response.status).toBe(400);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(gateway.core.pairing.isActive()).toBe(true);
  });

  it("keeps the Mac name from unpaired visitors", async () => {
    const me = await (await fetch(`${origin}/api/me`)).json() as { paired: boolean; macName?: string };
    expect(me.paired).toBe(false);
    expect(me.macName).toBeUndefined();
  });

  it("pairs with the code the Mac is showing and sets the device cookie", async () => {
    const code = gateway.core.pairing.current()?.display ?? "";
    const response = await pair(code);
    const body = await response.json() as { paired: boolean; device: { id: string; name: string } };
    expect(response.status).toBe(200);
    expect(body.paired).toBe(true);

    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("picky_remote=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    // Loopback http: no `Secure`, or the cookie would never be stored.
    expect(setCookie).not.toContain("Secure");
    cookie = setCookie.split(";")[0];

    // One code pairs one device.
    expect(gateway.core.pairing.isActive()).toBe(false);
    const me = await (await fetch(`${origin}/api/me`, { headers: { cookie } })).json() as { paired: boolean; macName?: string };
    expect(me.paired).toBe(true);
    expect(me.macName).toBeTruthy();
  });

  it("drops every push subscription of the device when DELETE carries no endpoint", async () => {
    const headers = { cookie, origin, "content-type": "application/json" };
    const subscription = (endpoint: string) => JSON.stringify({ endpoint, keys: { p256dh: "BPub", auth: "secret" } });
    for (const endpoint of ["https://fcm.googleapis.com/fcm/send/a", "https://web.push.apple.com/b"]) {
      expect((await fetch(`${origin}/api/push/subscription`, { method: "POST", headers, body: subscription(endpoint) })).status).toBe(200);
    }
    const deviceId = gateway.core.devices.list()[0]?.id ?? "";
    expect(gateway.core.devices.get(deviceId)?.pushSubscriptions).toHaveLength(2);

    const removed = await fetch(`${origin}/api/push/subscription`, { method: "DELETE", headers: { cookie, origin } });
    expect(removed.status).toBe(200);
    expect(gateway.core.devices.get(deviceId)?.pushSubscriptions).toHaveLength(0);
  });

  it("keeps the phone's choice about Pickle pushes while the Mac is in use, and about inbox and alarm pushes", async () => {
    type Preferences = { whileMacInUse: boolean; inbox?: boolean; alarms?: boolean };
    const read = async () => (await (await fetch(`${origin}/api/push/preferences`, { headers: { cookie } })).json()) as Preferences;
    const post = (body: unknown) => fetch(`${origin}/api/push/preferences`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(await read()).toEqual({ whileMacInUse: false, inbox: true, alarms: true });

    const saved = await post({ whileMacInUse: true });
    expect(await saved.json()).toEqual({ whileMacInUse: true, inbox: true, alarms: true });
    expect(await read()).toEqual({ whileMacInUse: true, inbox: true, alarms: true });
    expect(gateway.core.devices.list()[0]?.pushWhileMacInUse).toBe(true);

    // A page that names one kind changes only that one; an older page that names none changes neither.
    expect(await (await post({ whileMacInUse: true, alarms: false })).json()).toEqual({ whileMacInUse: true, inbox: true, alarms: false });
    expect(await (await post({ whileMacInUse: true })).json()).toEqual({ whileMacInUse: true, inbox: true, alarms: false });

    const malformed = await post({ whileMacInUse: "yes" });
    expect(malformed.ok).toBe(false);
    expect(await read()).toEqual({ whileMacInUse: true, inbox: true, alarms: false });
    await post({ whileMacInUse: true, alarms: true });
  });

  it("signs this Mac's browser in once from the hub's one-time link, and never through a tunnel", async () => {
    const url = await hub.openLocalBrowser();
    expect(url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/api/local-open\\?token=`));

    // A request that came through Tailscale Serve or cloudflared carries a forwarding header.
    const tunnelled = await fetch(url, { redirect: "manual", headers: { "x-forwarded-for": "100.64.0.9" } });
    expect(tunnelled.status).toBe(403);

    const opened = await fetch(url, { redirect: "manual" });
    expect(opened.status).toBe(303);
    expect(opened.headers.get("location")).toBe("/");
    const browserCookie = opened.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(browserCookie).not.toBe("");
    const me = await (await fetch(`${origin}/api/me`, { headers: { cookie: browserCookie } })).json() as { paired: boolean };
    expect(me.paired).toBe(true);
    await until(() => hub.devices.some((device) => device.local === true), "the Mac never listed the browser as this Mac's");

    // The link is spent: opening it again signs nothing in.
    const reused = await fetch(url, { redirect: "manual" });
    expect(reused.status).toBe(303);
    expect(reused.headers.get("set-cookie")).toBeNull();

    // An already-signed-in browser keeps its device instead of adding another.
    const before = gateway.core.devices.list().length;
    const again = await fetch(await hub.openLocalBrowser(), { redirect: "manual", headers: { cookie: browserCookie } });
    expect(again.status).toBe(303);
    expect(again.headers.get("set-cookie")).toBeNull();
    expect(gateway.core.devices.list().length).toBe(before);
  });

  it("refuses a WebSocket upgrade from another origin, and one with no cookie", async () => {
    await expect(openSocket({ cookie, origin: "http://evil.example" })).rejects.toThrow(/403/);
    await expect(openSocket({ origin })).rejects.toThrow(/401/);
  });

  it("keeps the hub socket to a loopback peer with the right token", async () => {
    await expect(openHubSocket({ Authorization: "Bearer wrong-token" })).rejects.toThrow(/401/);
    await expect(openHubSocket({})).rejects.toThrow(/401/);
    // A forwarding header means the request came through a tunnel, not from
    // Picky.app on this Mac.
    await expect(openHubSocket({ Authorization: `Bearer ${hubToken}`, "X-Forwarded-For": "203.0.113.9" }))
      .rejects.toThrow(/401/);
  });

  it("answers a page's first messages carried in its socket's address, and only those", async () => {
    const hello = { type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR", roomUpdates: true, kept: true };
    const client = await openSocket({ cookie, origin, opening: [hello, { type: "room.open", roomId: MAIN_ROOM_ID }] });
    try {
      const welcome = await client.waitFor((message) => message.type === "welcome");
      expect(welcome.opened).toBe(true);
      // Nothing was sent on the socket: the room list and the opened room follow the welcome.
      await client.waitFor((message) => message.type === "rooms");
      await client.waitFor((message) => message.type === "main.state");
    } finally {
      client.close();
    }

    // Anything that would change the Mac makes the address unread, and the page then sends its messages on the socket.
    const refused = await openSocket({ cookie, origin, opening: [hello, { type: "command", commandId: "c-address", command: { type: "main.new" } }] });
    try {
      const welcome = await refused.waitFor((message) => message.type === "welcome");
      expect(welcome.opened).toBeUndefined();
      await delay(300);
      expect(refused.count((message) => message.type === "rooms" || message.type === "command.result")).toBe(0);
      refused.send(hello);
      await refused.waitFor((message) => message.type === "rooms");
    } finally {
      refused.close();
    }
  });

  it("carries a conversation: hello, room.open, send, transaction, dedupe, revoke", async () => {
    const client = await openSocket({ cookie, origin });
    try {
      const welcome = await client.waitFor((message) => message.type === "welcome");
      expect(welcome.protocolVersion).toBe(REMOTE_PROTOCOL_VERSION);
      // A phone compares this with its own page to know it runs an older bundle.
      expect(welcome.webBuildId).toBe(servedWebBuild);

      // The hello the PWA sends: the full list first, then only the rooms that change.
      client.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: true, locale: "ko-KR", roomUpdates: true });
      const rooms = await client.waitFor((message) => message.type === "rooms");
      expect((rooms.rooms as Array<{ id: string }>).map((room) => room.id)).toContain(seededSessionId);
      // The daemon marked the finished Pickle unread; reading it on the phone clears the mark on that daemon.
      expect((rooms.rooms as Array<{ id: string; unread: boolean }>).find((room) => room.id === seededSessionId)?.unread).toBe(true);

      client.send({ type: "room.open", roomId: seededSessionId });
      const snapshot = await client.waitFor((message) => message.type === "session.snapshot");
      expect(snapshot.sessionId).toBe(seededSessionId);
      expect((snapshot.projection as { id?: string } | undefined)?.id).toBe(seededSessionId);
      // The phone gets the conversation without log lines (the gateway holds none either),
      // and the snapshot crosses the tunnel compressed.
      expect(client.extensions).toContain("permessage-deflate");
      expect(gateway.core.daemons.projection(seededSessionId)?.logs).toEqual([]);
      expect(snapshot.omittedFields).toContain("logs");
      expect((snapshot.projection as PickyAgentSession).logs).toEqual([]);
      expect((snapshot.projection as PickyAgentSession).messages?.length).toBeGreaterThan(0);
      const read = await client.waitFor(
        (message) => (message.type === "rooms" || message.type === "rooms.update")
          && (message.rooms as Array<{ id: string; unread: boolean }>).some((room) => room.id === seededSessionId && !room.unread),
        10_000,
      );
      // The rooms that changed, not the whole list again.
      expect(read.type).toBe("rooms.update");

      // The composer's slash autocomplete reads the Pickle's own command list from its daemon.
      client.send({ type: "query", queryId: "q-slash", query: { type: "session.slashCommands", sessionId: seededSessionId } });
      const slash = await client.waitFor((message) => message.type === "query.result" && message.queryId === "q-slash");
      expect(slash.ok).toBe(true);
      expect((slash.data as { commands: Array<{ name: string }> }).commands.map((command) => command.name)).toContain("skill:mock-skill");

      // The work panel's Git summary is the Host's `summary` document for the room's own folder. The seeded Pickle runs in a plain
      // temp folder, so the answer is "not a repository" (and carries only a code).
      client.send({ type: "query", queryId: "q-git", query: { type: "session.gitSummary", sessionId: seededSessionId } });
      const gitSummary = await client.waitFor((message) => message.type === "query.result" && message.queryId === "q-git");
      expect(gitSummary.ok).toBe(true);
      expect(gitSummary.data).toEqual({ kind: "summary", error: { code: "notGitRepository" } });

      // Once the room's folder is a repository the same query reads it: the folder came from the room, the phone named none.
      execFileSync("git", ["init", "-b", "main"], { cwd: daemonSupportDir, stdio: "ignore" });
      client.send({ type: "query", queryId: "q-git-2", query: { type: "session.gitSummary", sessionId: seededSessionId } });
      const repoSummary = await client.waitFor((message) => message.type === "query.result" && message.queryId === "q-git-2");
      expect(repoSummary.ok).toBe(true);
      expect(repoSummary.data).toMatchObject({ kind: "summary", repositoryName: basename(daemonSupportDir), branchName: "main", aheadCount: 0, behindCount: 0 });

      const probe = `E2E 후속 메시지 ${randomBytes(4).toString("hex")}`;
      const commandId = `cmd-${randomBytes(6).toString("hex")}`;
      client.send({
        type: "command",
        commandId,
        command: { type: "session.send", sessionId: seededSessionId, text: probe, kind: "followUp" },
      });
      const result = await client.waitFor((message) => message.type === "command.result" && message.commandId === commandId);
      expect(result.ok).toBe(true);

      // The message really reached the daemon: it comes back as a transaction
      // on the open room, not just as an ack.
      await client.waitFor(
        (message) => message.type === "session.transaction" && message.sessionId === seededSessionId
          && JSON.stringify(message).includes(probe),
        20_000,
      );
      expect(client.count((message) => message.type === "session.transaction"
        && (message.mutations as Array<{ type: string }>).some((mutation) => mutation.type === "logAppend" || mutation.type === "logsSet"))).toBe(0);

      // A retry after a dropped socket replays the first answer instead of
      // sending the message twice.
      client.send({
        type: "command",
        commandId,
        command: { type: "session.send", sessionId: seededSessionId, text: probe, kind: "followUp" },
      });
      const retry = await client.waitFor(
        (message) => message.type === "command.result" && message.commandId === commandId,
        10_000,
        1,
      );
      expect(retry.ok).toBe(true);
      await delay(1500);

      // Ask the daemon for a fresh projection and count what actually landed in
      // the conversation: the retry must not have sent the message twice.
      client.send({ type: "room.resync", roomId: seededSessionId });
      const resynced = await client.waitFor((message) => message.type === "session.snapshot", 20_000, 1);
      expect(userTextCount(resynced.projection, probe)).toBe(1);

      // A reply from the phone reaches the model, not only the journal: what the runtime queued (this mock never takes it) is the
      // follow-up envelope with `## Replying to`, while the row shows the typed words. Recording on the bubble once delivered is
      // covered by the supervisor tests.
      const replyText = `E2E 답장 ${randomBytes(4).toString("hex")}`;
      const replyCommandId = `cmd-${randomBytes(6).toString("hex")}`;
      client.send({
        type: "command",
        commandId: replyCommandId,
        command: { type: "session.send", sessionId: seededSessionId, text: replyText, kind: "followUp", replyTo: { role: "assistant", excerpt: "Step 2 needs the API key.\n## Not a heading", partial: true } },
      });
      const replyResult = await client.waitFor((message) => message.type === "command.result" && message.commandId === replyCommandId);
      expect(replyResult.ok).toBe(true);
      await client.waitFor((message) => message.type === "session.transaction" && message.sessionId === seededSessionId && JSON.stringify(message).includes("## Replying to"), 20_000);
      const snapshotsBefore = client.count((message) => message.type === "session.snapshot");
      client.send({ type: "room.resync", roomId: seededSessionId });
      const afterReply = await client.waitFor((message) => message.type === "session.snapshot", 20_000, snapshotsBefore);
      const queuedReply = ((afterReply.projection as PickyAgentSession).queuedFollowUps ?? []).find((item) => item.displayText === replyText);
      expect(queuedReply?.text).toContain(`## User follow-up\n- Source: text-follow-up\n- Channel: phone\n\n${replyText}`);
      expect(queuedReply?.text).toContain("## Replying to\nThe user is replying to one of your earlier messages. Excerpt (the part they selected):\n> Step 2 needs the API key.\n> ## Not a heading");
      expect(queuedReply?.text).not.toContain("## Screenshots");

      const deviceId = (welcome.device as { id: string }).id;
      const closed = client.closed();
      await gateway.core.revokeDevice(deviceId, "hub");
      expect(await closed).toBe(4401);

      // The cookie dies with the device.
      const me = await (await fetch(`${origin}/api/me`, { headers: { cookie } })).json() as { paired: boolean };
      expect(me.paired).toBe(false);
    } finally {
      client.close();
    }
  }, 60_000);
});

/**
 * The Mac renames the main agent. The phone has to see it on the room it already has open and on
 * every push after it, without the gateway restarting or the room list being rebuilt for
 * unrelated config changes. This replaces the stand-in hub, so it must stay the last block.
 */
describe("renaming the main agent while a phone is connected", () => {
  const publicUrl = "https://mac.tail1234.ts.net";
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/rename-e2e",
    keys: {
      p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
    },
  };

  it("updates the room title for the open phone and titles the next push with the new name", async () => {
    const macSocket = new WebSocket(`ws://127.0.0.1:${port}/hub`, { headers: { Authorization: `Bearer ${hubToken}` } });
    await new Promise<void>((resolveOpen, rejectOpen) => {
      macSocket.once("open", () => resolveOpen());
      macSocket.once("error", rejectOpen);
    });
    const sendFromMac = (message: Record<string, unknown>) => macSocket.send(JSON.stringify(message));
    const config = (extra: Record<string, unknown> = {}) => ({
      type: "hub.config",
      publicUrl,
      dictation: { available: true },
      ...extra,
    });
    let client: TestClient | undefined;
    try {
      sendFromMac({ type: "hub.hello", protocolVersion: HUB_PROTOCOL_VERSION, appVersion: "rename-e2e", macName: "Rename Mac" });
      sendFromMac(config());
      sendFromMac({ type: "hub.pairing.start" });
      await until(() => gateway.core.pairing.current() !== undefined, "no pairing code was issued");
      const paired = await pair(gateway.core.pairing.current()?.display ?? "");
      const phoneCookie = (paired.headers.get("set-cookie") ?? "").split(";")[0];
      expect(phoneCookie).not.toBe("");
      const subscribed = await fetch(`${origin}/api/push/subscription`, {
        method: "POST",
        headers: { cookie: phoneCookie, origin, "content-type": "application/json" },
        body: JSON.stringify(subscription),
      });
      expect(subscribed.status).toBe(200);
      const deviceId = gateway.core.devices.list().find((device) => device.pushSubscriptions.length > 0)?.id ?? "";
      expect(deviceId).not.toBe("");

      client = await openSocket({ cookie: phoneCookie, origin });
      client.send({ type: "hello", protocolVersion: REMOTE_PROTOCOL_VERSION, visible: false, locale: "ko-KR" });
      const mainTitles = (message: Message) => (message.rooms as Array<{ id: string; title: string }>).find((room) => room.id === "main")?.title;
      const firstRooms = await client.waitFor((message) => message.type === "rooms");
      expect(mainTitles(firstRooms)).toBe("Picky");

      const notifications: Array<{ roomId: string; roomTitle: string }> = [];
      vi.spyOn(gateway.core.push, "notify").mockImplementation(async (_deviceIds, notification) => {
        if ("roomTitle" in notification) notifications.push({ roomId: notification.roomId, roomTitle: notification.roomTitle });
        return 1;
      });

      // A config that only moves the public address leaves the room list alone. Connecting and
      // replacing the hub schedule rebuilds of their own, which a loaded machine can deliver late:
      // count from a list that has stopped changing, so one of those is not taken for the config's.
      const roomsBefore = () => (client as TestClient).count((message) => message.type === "rooms");
      let roomsSeen = roomsBefore();
      for (;;) {
        await delay(ROOM_REBUILD_DEBOUNCE_MS * 3);
        if (roomsBefore() === roomsSeen) break;
        roomsSeen = roomsBefore();
      }
      const macBefore = (client as TestClient).count((message) => message.type === "mac");
      sendFromMac(config({ publicUrl: "https://mac2.tail1234.ts.net" }));
      sendFromMac(config());
      // Each config is answered with the Mac state; after both, a rebuild they scheduled would fire within one debounce.
      await until(() => (client as TestClient).count((message) => message.type === "mac") >= macBefore + 2, "the configs were not applied");
      await delay(ROOM_REBUILD_DEBOUNCE_MS * 3);
      expect(roomsBefore()).toBe(roomsSeen);

      // A rename reaches the open phone as a new room list, with the room id unchanged.
      sendFromMac(config({ mainAgentDisplayName: "  루미  " }));
      const renamed = await client.waitFor((message) => message.type === "rooms" && mainTitles(message) === "루미");
      expect((renamed.rooms as Array<{ id: string }>)[0].id).toBe("main");
      expect(gateway.core.roomTitle("main")).toBe("루미");

      // The next push uses the saved name, and the rename itself pushed nothing.
      expect(notifications).toEqual([]);
      gateway.core.commandContext().onMainSend(deviceId);
      gateway.core.main.handleEvent({
        type: "mainMessageAppended",
        message: { role: "assistant", text: "끝났어요", createdAt: new Date().toISOString() },
      });
      await until(() => notifications.length > 0, "no push followed the rename");
      expect(notifications).toEqual([{ roomId: "main", roomTitle: "루미" }]);

      // An invalid name costs only the name: the address keeps working and the title falls back.
      sendFromMac(config({ mainAgentDisplayName: "Lu\u202emi" }));
      await client.waitFor((message) => message.type === "rooms" && mainTitles(message) === "Picky");
      expect(gateway.core.push.enabled).toBe(true);
    } finally {
      vi.restoreAllMocks();
      client?.close();
      macSocket.close();
    }
  }, 30_000);
});

/* ------------------------------------------------------------------ */

type Message = Record<string, unknown> & { type: string };

interface TestClient {
  send: (message: Record<string, unknown>) => void;
  waitFor: (predicate: (message: Message) => boolean, timeoutMs?: number, skip?: number) => Promise<Message>;
  count: (predicate: (message: Message) => boolean) => number;
  /** The negotiated `Sec-WebSocket-Extensions`. */
  extensions: string;
  closed: () => Promise<number>;
  close: () => void;
}

async function openSocket(options: { cookie?: string; origin: string; opening?: unknown[] }): Promise<TestClient> {
  const address = new URL(`ws://127.0.0.1:${port}/api/ws`);
  if (options.opening) address.searchParams.set(REMOTE_OPENING_PARAM, JSON.stringify(options.opening));
  const socket = new WebSocket(address, {
    headers: {
      Origin: options.origin,
      Host: `127.0.0.1:${port}`,
      ...(options.cookie ? { Cookie: options.cookie } : {}),
    },
  });
  const received: Message[] = [];
  socket.on("message", (data) => received.push(JSON.parse(data.toString()) as Message));

  await new Promise<void>((resolveOpen, rejectOpen) => {
    socket.once("open", () => resolveOpen());
    socket.once("unexpected-response", (_request, response) => rejectOpen(new Error(`upgrade refused: ${response.statusCode}`)));
    socket.once("error", (error) => rejectOpen(error));
  });

  return {
    send: (message) => socket.send(JSON.stringify(message)),
    waitFor: async (predicate, timeoutMs = 10_000, skip = 0) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const matches = received.filter(predicate);
        if (matches.length > skip) return matches[skip];
        await delay(50);
      }
      throw new Error(`no matching message within ${timeoutMs} ms (saw ${received.map((item) => item.type).join(", ")})`);
    },
    count: (predicate) => received.filter(predicate).length,
    extensions: socket.extensions,
    closed: () => new Promise<number>((resolveClose) => socket.once("close", (code) => resolveClose(code))),
    close: () => socket.close(),
  };
}

async function openHubSocket(headers: Record<string, string>): Promise<void> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/hub`, { headers });
  try {
    await new Promise<void>((resolveOpen, rejectOpen) => {
      socket.once("open", () => resolveOpen());
      socket.once("unexpected-response", (_request, response) => rejectOpen(new Error(`upgrade refused: ${response.statusCode}`)));
      socket.once("error", (error) => rejectOpen(error));
    });
  } finally {
    socket.close();
  }
}

function pair(code: string): Promise<Response> {
  return fetch(`${origin}/api/pair`, {
    method: "POST",
    headers: { "content-type": "application/json", Origin: origin },
    body: JSON.stringify({ code, deviceName: "E2E iPhone" }),
  });
}

/**
 * How many times the user's text exists in the conversation. A follow-up sent
 * while the Pickle is mid-turn waits in the queue instead of becoming a
 * message, so both places count.
 */
function userTextCount(projection: unknown, text: string): number {
  const session = projection as {
    messages?: Array<{ kind?: string; text?: string }>;
    queuedFollowUps?: Array<{ text?: string }>;
    queuedSteers?: Array<{ text?: string }>;
  } | undefined;
  const messages = (session?.messages ?? []).filter((item) => item.kind === "user_text" && item.text?.includes(text));
  const queued = [...(session?.queuedFollowUps ?? []), ...(session?.queuedSteers ?? [])]
    .filter((item) => item.text?.includes(text));
  return messages.length + queued.length;
}

function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function until(condition: () => boolean, message: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await delay(50);
  }
  throw new Error(message);
}

