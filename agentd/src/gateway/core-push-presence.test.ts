/**
 * Pickle pushes while someone is using the Mac.
 *
 * A phone that keeps "also while using the Mac" off gets no Pickle push while
 * the Mac reports recent input on an unlocked screen; the Mac's dock already
 * shows the Pickle. Everything else still pushes: a phone that turned the
 * option on, a locked or idle Mac, a Mac that does not answer, and the main
 * room, whose questions often follow a request sent from the phone. Driven
 * through the production path: a room-list rebuild that sees a Pickle finish.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickyAgentSession } from "../protocol.js";
import type { HubRequest } from "../remote/hub-protocol.js";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore } from "./core.js";
import { HubRequestError } from "./hub-link.js";

let supportDir: string;
let core: GatewayCore;
let sessions: Map<string, PickyAgentSession>;
let presence: { idleSeconds: number; locked: boolean } | "silent";
let presenceAsked: number;
let pushes: Array<{ roomId: string; kind: string; deviceIds: string[] }>;
let quietPhone: string;
let loudPhone: string;

function pickle(status: PickyAgentSession["status"]): PickyAgentSession {
  return {
    id: "pickle-1",
    title: "Release notes",
    status,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    logs: [],
    tools: [],
    artifacts: [],
    changedFiles: [],
    messages: [],
  } as PickyAgentSession;
}

async function pairPhone(name: string, endpoint: string): Promise<string> {
  const { device } = await core.devices.add(name);
  await core.devices.addSubscription(device.id, { endpoint, keys: { p256dh: "p256dh-key", auth: "auth-key" } });
  return device.id;
}

/** Push evaluation runs off the rebuild; settle it before asserting. */
async function rebuild(): Promise<void> {
  core.rebuildRooms();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function finishPickle(): Promise<void> {
  sessions.set("pickle-1", pickle("running"));
  await rebuild();
  sessions.set("pickle-1", pickle("completed"));
  await rebuild();
}

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-core-presence-"));
  core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
  });
  await core.start();
  core.push.setSubject("https://mac.example");

  sessions = new Map();
  presence = { idleSeconds: 4, locked: false };
  presenceAsked = 0;
  pushes = [];
  vi.spyOn(core.daemons, "sessionIds").mockImplementation(() => [...sessions.keys()]);
  vi.spyOn(core.daemons, "projection").mockImplementation((sessionId) => sessions.get(sessionId));
  vi.spyOn(core.hub, "connected", "get").mockImplementation(() => true);
  vi.spyOn(core.hub, "request").mockImplementation(async (_deviceId: string | undefined, request: HubRequest) => {
    if (request.type !== "mac.presence") throw new Error(`unexpected hub request ${request.type}`);
    presenceAsked += 1;
    if (presence === "silent") throw new HubRequestError("timeout", "The Mac did not answer in time.");
    return presence;
  });
  vi.spyOn(core.push, "notify").mockImplementation(async (deviceIds, notification) => {
    if ("roomId" in notification) pushes.push({ roomId: notification.roomId, kind: notification.kind, deviceIds: [...deviceIds] });
    return deviceIds.length;
  });

  quietPhone = await pairPhone("Quiet phone", "https://web.push.apple.com/quiet");
  loudPhone = await pairPhone("Loud phone", "https://fcm.googleapis.com/fcm/send/loud");
  await core.devices.setPushWhileMacInUse(loudPhone, true);
});

afterEach(async () => {
  core.stop();
  vi.restoreAllMocks();
  await rm(supportDir, { recursive: true, force: true });
});

describe("Pickle pushes while someone uses the Mac", () => {
  it("reach only the phone that asked for them while the Mac is in use", async () => {
    await finishPickle();
    expect(pushes).toEqual([{ roomId: "pickle-1", kind: "completed", deviceIds: [loudPhone] }]);
  });

  it.each([
    ["the Mac is locked", { idleSeconds: 4, locked: true }],
    ["nobody touched the Mac for two minutes", { idleSeconds: 120, locked: false }],
    ["the Mac does not answer", "silent" as const],
  ])("reach every phone when %s", async (_case, answer) => {
    presence = answer;
    await finishPickle();
    expect(pushes).toEqual([{ roomId: "pickle-1", kind: "completed", deviceIds: [quietPhone, loudPhone] }]);
  });

  it("do not ask the Mac when every phone wants them anyway", async () => {
    await core.devices.setPushWhileMacInUse(quietPhone, true);
    await finishPickle();
    expect(presenceAsked).toBe(0);
    expect(pushes[0]?.deviceIds).toEqual([quietPhone, loudPhone]);
  });
});

describe("the main room", () => {
  it("still asks the phone a question while the Mac is in use", async () => {
    await rebuild();
    vi.spyOn(core.main, "hasPendingQuestion", "get").mockReturnValue(true);
    await rebuild();
    expect(pushes).toEqual([{ roomId: "main", kind: "question", deviceIds: [quietPhone, loudPhone] }]);
  });
});
