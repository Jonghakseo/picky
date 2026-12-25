/** The Remote access page's rules (`PickyHubRemoteAccessPresentationTests`, `PickyRemoteActivityTests`). */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { RemoteAccessStateSchema } from "@src/host/remote-access-protocol";
import { setLocale } from "../../i18n";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { activityRows } from "./activity";
import {
  approvalLine, countdown, daysToRevocation, deviceMeta, formattedCode, lockBody, lockDetail, momentText, offersNotificationChannel, overallLine, pairingAddress, pairingAvailability, pairingPayload,
  telegramLine, trustHint, urlField, waitingText, webLine,
} from "./model";
import { remoteData } from "./host-data";
import { qrCode } from "./qr";
import type { ActivityEntry, MessengerStatus, RemoteData, RemoteDevice, RemoteSettings } from "./types";

beforeAll(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});

const settings = (part: Partial<RemoteSettings> = {}): RemoteSettings => ({
  enabled: true, entrance: "tailscale", cloudflareMode: "quick", cloudflareURL: "", port: 17_640, keepAwake: false, telegram: { enabled: false, notifyPickles: true, notifyWhileMacInUse: false },
  notificationChannel: "both", trustedNetworkPairing: false, webVaultAlwaysAllow: false, ...part,
});
const data = (part: Partial<RemoteData> = {}): RemoteData => ({
  gateway: { kind: "running" }, isHubConnected: true, isRunByBackgroundHost: false, publicUrl: "https://mac.tail.ts.net", localUrl: "http://127.0.0.1:17640", isOpeningBrowser: false, isRequestingSpeech: false,
  tailscale: { setup: "connected", isServing: true, isBusy: false, canOpenApp: true }, quickTunnel: { state: { kind: "stopped" }, isRechecking: false, addressChanged: false }, devices: [], releaseUnsaved: false, isReleasing: false,
  pairing: { kind: "idle" }, telegram: { hasToken: true, isRequestingLink: false, isApproving: false }, activity: { entries: [], hasMore: false, isLoading: false }, roomTitles: {}, ...part,
});
const { publicUrl: _, ...withoutAddress } = data();
const quick = settings({ entrance: "cloudflare" });

describe("the lines about the server", () => {
  // parity: P10-125
  it("follow the gateway for whichever channel needs it", () => {
    expect(overallLine(settings({ enabled: false }), { kind: "failed", reason: "x" })).toEqual(overallLine(settings({ enabled: false }), { kind: "running" }));
    const telegramOnly = settings({ enabled: false, telegram: { enabled: true, notifyPickles: true, notifyWhileMacInUse: false } });
    expect(overallLine(telegramOnly, { kind: "running" }).tone).toBe("success");
    expect(overallLine(telegramOnly, { kind: "stopped" }).text).toBe(overallLine(telegramOnly, { kind: "starting" }).text);
    expect(overallLine(settings(), { kind: "failed", reason: "Port 17640 is taken" })).toEqual({ tone: "error", text: "Port 17640 is taken", canRestart: true });
  });

  // parity: P10-129
  it("tell an address from none, one on its way, and one that leads elsewhere", () => {
    expect(webLine(settings({ enabled: false }), data())).toBeUndefined();
    expect(webLine(settings(), data({ gateway: { kind: "failed", reason: "x" } }))).toBeUndefined();
    expect(webLine(settings(), data())).toMatchObject({ tone: "success", text: expect.stringContaining("https://mac.tail.ts.net") });
    expect(webLine(settings({ entrance: "localOnly" }), withoutAddress)?.tone).toBe("success");
    expect(webLine(settings(), withoutAddress)?.tone).toBe("warning");
    const starting = { ...withoutAddress, quickTunnel: { ...withoutAddress.quickTunnel, state: { kind: "starting" } as const } };
    expect(webLine(quick, starting)?.tone).toBe("neutral");
    expect(webLine(quick, { ...starting, quickTunnel: { ...starting.quickTunnel, state: { kind: "failed", reason: "x" } } })?.tone).toBe("warning");
    const stranger = data({ publicUrl: "https://a.trycloudflare.com", quickTunnel: { state: { kind: "running", url: "https://a.trycloudflare.com" }, strangerStatus: 530, isRechecking: false, addressChanged: false } });
    expect(webLine(quick, stranger)?.tone).toBe("warning");
    // The check is about the temporary address only.
    expect(webLine(settings(), stranger)?.tone).toBe("success");
  });

  // parity: P10-142
  it("say why no device can be connected", () => {
    const reason = (s: RemoteSettings, d: RemoteData): string | undefined => { const { isAvailable, detailKey } = pairingAvailability(s, d); return isAvailable ? undefined : detailKey.split(".").at(-1); };
    expect(reason(settings(), data())).toBeUndefined();
    expect(reason(settings({ enabled: false }), data())).toBe("disabledOff");
    expect(reason(settings(), data({ isHubConnected: false }))).toBe("disabledDisconnected");
    expect(reason(settings(), data({ lock: { isLocked: true, isUnreadable: false, isUnsaved: false } }))).toBe("disabledLocked");
    expect(reason(settings(), withoutAddress)).toBe("disabledEntrance");
    expect(reason(settings({ entrance: "localOnly" }), withoutAddress)).toBeUndefined();
    expect(reason(quick, data({ quickTunnel: { state: { kind: "running", url: "u" }, strangerStatus: 404, isRechecking: false, addressChanged: false } }))).toBe("disabledUnreachable");
  });
});

describe("an address of one's own", () => {
  // parity: P10-141
  it("takes what people paste and refuses what is not https", () => {
    expect(["picky.example.com/", " https://picky.example.com// ", "https://a.b:8443/x/"].map((text) => urlField(text, "").next)).toEqual(["https://picky.example.com", "https://picky.example.com", "https://a.b:8443/x"]);
    expect(["http://a.b", " / ", "a b", "ftp://a"].map((text) => urlField(text, "").isInvalid)).toEqual([true, true, true, true]);
    expect(urlField("picky.dev/", "https://picky.dev")).toEqual({ isInvalid: false, isUnsaved: false, next: "https://picky.dev" });
    expect(urlField("http://x", "https://picky.dev")).toEqual({ isInvalid: true, isUnsaved: true });
    expect(urlField("", "https://picky.dev")).toEqual({ isInvalid: false, isUnsaved: true, next: "" });
    expect(urlField(" ", "").isUnsaved).toBe(false);
  });
});

describe("pairing", () => {
  const session = { code: "abcd-efgh", expiresAt: 0 };

  // parity: P10-148, P24-068, P24-069
  it("prefers the gateway's own link, and names the address the user chose", () => {
    expect(pairingPayload({ ...session, url: "https://x/#pair=1" }, settings(), data())).toBe("https://x/#pair=1");
    expect(pairingPayload(session, settings(), data())).toBe("https://mac.tail.ts.net/#pair=ABCDEFGH");
    expect(pairingPayload(session, settings({ entrance: "localOnly" }), withoutAddress)).toBe("http://127.0.0.1:17640/#pair=ABCDEFGH");
    expect(pairingPayload(session, settings(), withoutAddress)).toBeUndefined();
    expect(pairingAddress(settings({ entrance: "localOnly" }), data())).toBe("http://127.0.0.1:17640");
    expect(pairingAddress(settings(), data())).toBe("https://mac.tail.ts.net");
    expect([formattedCode("abcdefgh"), formattedCode("abc")]).toEqual(["ABCD-EFGH", "ABC"]);
    expect([countdown(300_000, 0), countdown(9_001, 0), countdown(0, 5)]).toEqual(["5:00", "0:10", "0:00"]);
  });

  // parity: P10-143, P10-152
  it("points at the trusted network switch only for a device it would let in", () => {
    expect(trustHint("tailscale", settings())).toBeTruthy();
    expect(trustHint("local", settings())).toBeTruthy();
    expect(trustHint("cloudflare", settings())).toBeUndefined();
    expect(trustHint("tailscale", settings({ trustedNetworkPairing: true }))).toBeUndefined();
    expect(trustHint("local", quick)).toBeUndefined();
    expect(trustHint(undefined, settings())).toBeUndefined();
    expect(waitingText(settings({ trustedNetworkPairing: true }))).not.toBe(waitingText(settings()));
    expect(waitingText({ ...quick, trustedNetworkPairing: true })).toBe(waitingText(settings()));
  });
});

describe("the QR code", () => {
  // parity: P10-148, P24-070
  it("reads back as the link, at every size", () => {
    // The phone app's own reader (web/phone).
    const jsQR = createRequire(path.join(process.cwd(), "../web/phone/package.json"))("jsqr") as (pixels: Uint8ClampedArray, width: number, height: number) => { data: string; version: number } | null;
    const versions = new Set<number>();
    for (const text of ["a", "https://t.me/picky_bot?start=abc", `https://mac.tail1234.ts.net/#pair=ABCDEFGH`, ...[20, 60, 80, 100, 120, 150, 175, 200, 213].map((length) => "https://x.dev/".padEnd(length, "aB3-"))]) {
      const code = qrCode(text)!;
      const [cell, quiet] = [3, 4];
      const width = (code.length + quiet * 2) * cell;
      const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
      code.forEach((row, y) => row.forEach((isDark, x) => {
        for (let dy = 0; isDark && dy < cell; dy += 1) for (let dx = 0; dx < cell; dx += 1) pixels.fill(0, (((y + quiet) * cell + dy) * width + (x + quiet) * cell + dx) * 4, (((y + quiet) * cell + dy) * width + (x + quiet) * cell + dx) * 4 + 3);
      }));
      const read = jsQR(pixels, width, width);
      expect(read?.data).toBe(text);
      versions.add(read!.version);
    }
    expect(versions.size).toBeGreaterThanOrEqual(8);
    expect([qrCode(""), qrCode("x".repeat(214))]).toEqual([undefined, undefined]);
  });
});

// parity: P24-070
it("says in its own format bits that it can lose what medium correction makes good", () => {
  for (const text of ["a", "https://mac.tail1234.ts.net/#pair=ABCDEFGH"]) {
    const code = qrCode(text)!;
    // The first two of the fifteen, under the fixed mask 101010000010010: level M is 00.
    expect([code[8]![0], code[8]![1]]).toEqual([true, false]);
  }
});

describe("devices and the lock", () => {
  const now = new Date(2026, 4, 6, 15, 0).getTime();
  const day = 86_400_000;
  const device = (part: Partial<RemoteDevice> = {}): RemoteDevice => ({ id: "d", name: "iPhone", isLocal: false, isOnline: false, pushEnabled: true, ...part });

  // parity: P10-146
  it("counts down a quiet device's last two weeks", () => {
    expect([15 * day, 14 * day, day + 1, 5, -day].map((left) => daysToRevocation(device({ autoRevokeAt: now + left }), now))).toEqual([undefined, 14, 2, 1, 1]);
    expect(daysToRevocation(device({ autoRevokeAt: now + 5, isOnline: true }), now)).toBeUndefined();
    expect(daysToRevocation(device(), now)).toBeUndefined();
  });

  // parity: P10-145
  it("puts what is known about a device on one line", () => {
    expect(deviceMeta(device({ isOnline: true, lastOrigin: "100.1.2.3" }), now).split(" \u00b7 ")).toHaveLength(4);
    expect(deviceMeta(device({ lastSeenAt: now - 3 * 3_600_000 }), now)).toContain("3 hours ago");
    expect(deviceMeta(device({ pushEnabled: false }), now).split(" \u00b7 ")).toHaveLength(3);
  });

  // parity: P10-156, P10-159, P24-081, P24-082
  it("says who locked it, when and from where", () => {
    const plain = (text: string): string => text.replace(/\s/g, " ");
    expect(plain(momentText(now, now))).toBe("3:00 PM");
    expect(plain(momentText(now - day, now))).toBe("May 5 3:00 PM");
    expect(plain(momentText(new Date(2025, 11, 31, 9, 5).getTime(), now))).toBe("Dec 31, 2025 9:05 AM");
    const lock = { isLocked: true, isUnreadable: false, isUnsaved: false };
    expect(plain(lockDetail({ ...lock, lockedAt: now, by: { kind: "device", name: "Fold", ingress: "tailscale", ip: "100.1.2.3" } }, now))).toMatch(/Fold.* \u00b7 3:00 PM \u00b7 .*Tailscale.* \u00b7 100\.1\.2\.3$/);
    expect(lockDetail(lock, now)).toBe(lockDetail({ ...lock, lockedAt: now, isUnreadable: true }, now));
    expect(lockDetail({ ...lock, isUnreadable: true }, now)).toBe("Who locked it and when couldn't be read.");
    expect([lockBody(false, true).includes("revoke it below first"), lockBody(false, false).includes("revoke it below first")]).toEqual([true, false]);
    expect(lockBody(true, true)).toContain("Telegram");
    expect(lockBody(true, true)).not.toBe(lockBody(false, true));
    expect(lockBody(false, false)).not.toBe(lockBody(false, true));
  });
});

describe("Telegram", () => {
  const line = (status: Partial<MessengerStatus> | undefined, hasToken = true, gateway: RemoteData["gateway"] = { kind: "running" }) =>
    telegramLine(true, { hasToken, isRequestingLink: false, isApproving: false, ...(status ? { status: { state: "off", candidates: [], ...status } } : {}) }, gateway);

  // parity: P10-162, P10-163
  it("has one line for each state", () => {
    expect(telegramLine(false, { hasToken: true, isRequestingLink: false, isApproving: false }, { kind: "running" })).toMatchObject({ tone: "neutral", suggestsPicky: true });
    expect(line(undefined, false)).toMatchObject({ tone: "warning", suggestsPicky: true });
    const connecting = line({ state: "connecting" });
    expect(connecting.tone).toBe("neutral");
    // The stored token is newer than the gateway's word for it, and the gateway's own failure is said elsewhere.
    for (const other of [line({ state: "tokenRequired" }), line(undefined), line({ state: "connected", owner: { name: "A" } }, true, { kind: "failed", reason: "x" })]) expect(other).toEqual(connecting);
    expect(line({ state: "awaitingOwner", account: { name: "Bot", username: "picky_bot" } })).toMatchObject({ tone: "warning", acceptsOwner: true, text: expect.stringContaining("@picky_bot") });
    expect(line({ state: "connected", owner: { name: "Ada", username: "" } })).toMatchObject({ tone: "success", acceptsOwner: false, text: expect.stringContaining("Ada") });
  });

  // parity: P10-162
  it("offers a restart only for a failure that a new token does not fix", () => {
    const restarts = (failure: MessengerStatus["failure"], state: MessengerStatus["state"] = "failed") => line({ state, ...(failure ? { failure } : {}) }).canRestart ?? false;
    expect([restarts("failed"), restarts("conflict"), restarts(undefined), restarts("unauthorized"), restarts("invalidCredential"), restarts("conflict", "reconnecting"), restarts("rateLimited", "reconnecting")]).toEqual([true, true, true, false, false, false, false]);
    expect(line({ state: "reconnecting", failure: "rateLimited" }).text).not.toBe(line({ state: "reconnecting" }).text);
  });

  // parity: P10-165, P10-168, P19-224
  it("offers a channel only when both send", () => {
    expect([approvalLine("approved").tone, approvalLine("wrongCode").tone]).toEqual(["success", "error"]);
    const both = { enabled: true, notifyPickles: true, notifyWhileMacInUse: false };
    expect([settings({ telegram: both }), settings({ telegram: { ...both, notifyPickles: false } }), settings({ telegram: both, enabled: false })].map(offersNotificationChannel)).toEqual([true, false, false]);
  });
});

describe("recent activity", () => {
  const log: ActivityEntry[] = readFileSync(path.join(process.cwd(), "../contracts/remote/audit/activity.jsonl"), "utf8").trim().split("\n").map((line, index) => {
    const { at, action, ...fields } = JSON.parse(line) as Record<string, string>;
    return { id: String(index), at: Date.parse(at!), action: action!, fields };
  });
  const rows = () => activityRows(log, [{ id: "dev_4mac7", name: "My Mac's Chrome" }], { "session-release": "Release notes" });

  // parity: P10-170, P10-174
  it("has a sentence of its own for every kind the gateway writes", () => {
    // A kind of a newer gateway shows its name.
    const unknown = activityRows([{ id: "x", at: 0, action: "moon.phase", fields: {} }], [], {})[0]!.sentence;
    expect(unknown).toContain("moon.phase");
    for (const row of rows()) {
      const { action, fields } = log[Number(row.id)]!;
      expect(row.sentence, action).not.toMatch(/settings\.remote|%[@l]/);
      expect(row.sentence, action).not.toBe(unknown.replace("moon.phase", action));
      if (typeof fields.sessionId === "string" && !["file.read"].includes(action) && !("shellCommand" in fields) && fields.type !== "session.abort") expect(row.sentence, `${action} ${String(fields.type)}`).toMatch(/\u201cRelease notes\u201d|Pickle|Picky/);
    }
    expect(rows().find(({ id }) => log[Number(id)]!.action === "file.read")!.sentence).toMatch(/report\.md/);
    expect(rows().find(({ id }) => log[Number(id)]!.action === "file.read")!.sentence).not.toContain("docs/");
  });

  // parity: P10-173, P10-175
  it("names a device from the list, else from its own lines, and marks only a first address", () => {
    const found = rows();
    expect(found.find(({ id }) => log[Number(id)]!.action === "localOpen")!.actor).toBe("My Mac's Chrome");
    expect(found.find(({ id }) => log[Number(id)]!.action === "upload")).toMatchObject({ actor: "Galaxy Z Fold", origin: expect.stringMatching(/Cloudflare.* \u00b7 203\.0\.113\.9/) });
    expect(found.filter(({ isNewAddress }) => isNewAddress).map(({ id }) => log[Number(id)]!.action)).toEqual(["device.newAddress"]);
    const lone = (action: string, fields: Record<string, string>) => activityRows([{ id: "1", at: 0, action, fields }], [], {})[0]!;
    expect(lone("upload", { deviceId: "gone" }).actor).toBeTruthy();
    expect(lone("lockout", { ip: "1.2.3.4" })).toMatchObject({ origin: "1.2.3.4" });
    expect(lone("lockout", { ip: "1.2.3.4" }).actor).toBeUndefined();
    expect(lone("messenger.drop", { reason: "notOwner" }).actor).toBe("Telegram");
    expect(lone("device.revoke", { by: "hub", deviceId: "d" }).actor).toBe(lone("remote.unlock", {}).actor);
  });
});

describe("what the Host sends", () => {
  const snapshot = (name: string) => RemoteAccessStateSchema.parse(JSON.parse(readFileSync(path.join(process.cwd(), "../contracts/remote-access-protocol", `remote-access-snapshot-${name}.event.json`), "utf8")).state);
  const off = snapshot("off");

  // parity: P24-005, P24-008, P24-012, P24-051
  it("reads as the Mac's words for each code, and as a program's own line where it printed one", () => {
    const failed = (gateway: object) => { const { gateway: state } = remoteData({ ...off, gateway: { kind: "failed", ...gateway } as never }, null, {})!; return state.kind === "failed" ? state.reason : undefined; };
    expect([failed({ reason: "portInUse", port: 17_640 }), failed({ reason: "exited", exitStatus: 3 }), failed({ reason: "notBuilt" }), failed({ reason: "protocolMismatch" })]).toEqual([
      "Another app is using port 17640. Quit it, then choose Restart.", "The access server stopped (exit code 3). Restarting it.", "The access server file is missing. Reinstall Picky.", "The app and the access server are different versions. Reinstall Picky.",
    ]);
    const tunnel = (state: object) => remoteData({ ...off, quickTunnel: { ...off.quickTunnel, state: { kind: "failed", ...state } } }, null, {})!.quickTunnel.state;
    expect([tunnel({ message: "no route" }), tunnel({ exitStatus: 2 })]).toEqual([{ kind: "failed", reason: "no route" }, { kind: "failed", reason: "cloudflared stopped (exit code 2)." }]);
    expect(remoteData({ ...off, tailscale: { ...off.tailscale, error: { code: "commandFailed", message: "https://login.tailscale.com/x" } } }, null, {})!.tailscale.error).toBe("https://login.tailscale.com/x");
  });

  // parity: P24-078
  it("says where a device came from last, and shows nothing without a Host that runs it", () => {
    const device = { id: "d", name: "iPhone", isLocal: false, isOnline: false, pushEnabled: true, createdAt: 1 };
    const origin = (part: object) => remoteData({ ...off, devices: [{ ...device, ...part }] }, null, {})!.devices[0]!.lastOrigin;
    expect([origin({ lastIp: "100.101.4.22", lastIngress: "tailscale" }), origin({ lastIp: "10.0.0.2" }), origin({})]).toEqual(["Tailscale Serve \u00b7 100.101.4.22", "10.0.0.2", undefined]);
    expect(remoteData(null, null, {})).toBeUndefined();
    expect(remoteData(snapshot("locked"), { entries: [], hasMore: true, isLoading: false }, { s: "Title" })).toMatchObject({ lock: { isLocked: true }, activity: { hasMore: true }, roomTitles: { s: "Title" } });
  });
});
