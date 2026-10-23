/**
 * A phone opening a Pickle's room hints the Host to start that Pickle's sleeping child. The hint is
 * fire-and-forget: one per room per 30 seconds, none for the main room, none while the Mac is offline, none for an
 * archived Pickle or one whose state is not known yet.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore, WARM_HINT_INTERVAL_MS, type ClientHandle } from "./core.js";
import { MAIN_ROOM_ID } from "../remote/constants.js";
import type { DaemonLink } from "./daemon-link.js";
import type { HubOverlay } from "./hub-link.js";
import type { PickyAgentSession } from "../protocol.js";

let supportDir: string;
let core: GatewayCore;
let sent: Array<{ type: string; sessionId?: string }>;
let connected: boolean;
let failSend: boolean;
let projections: Map<string, Partial<PickyAgentSession>>;

beforeEach(async () => {
  vi.useFakeTimers();
  supportDir = await mkdtemp(join(tmpdir(), "picky-core-warm-"));
  core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
  });
  sent = [];
  connected = true;
  failSend = false;
  projections = new Map([["pickle-1", {}], ["pickle-2", {}]]);
  vi.spyOn(core.daemons, "projection").mockImplementation((sessionId) => projections.get(sessionId) as PickyAgentSession | undefined);
  vi.spyOn(core.hub, "connected", "get").mockImplementation(() => connected);
  const host = { send: async (command: { type: string; sessionId?: string }) => { sent.push(command); if (failSend) throw new Error("Unknown command"); } } as unknown as DaemonLink;
  vi.spyOn(core.daemons, "host").mockImplementation(() => host);
  // Opening a room refreshes its snapshot from the Host; these tests only look at what the Host was sent.
  vi.spyOn(core.daemons, "refreshSnapshot").mockRejectedValue(new Error("no snapshot in this test"));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  core.stop();
  await rm(supportDir, { recursive: true, force: true });
});

function phone(): ClientHandle {
  return { deviceId: "device-1", visible: true, openRooms: new Set<string>(), send: () => {}, close: () => {} };
}
const warmHints = () => sent.filter((command) => command.type === "warmSession");

describe("warming a Pickle's child when a phone opens its room", () => {
  it("sends one hint for the room, and no second one within 30 seconds", async () => {
    const client = phone();
    await core.openRoom(client, "pickle-1");
    await core.openRoom(client, "pickle-1", true);
    vi.advanceTimersByTime(WARM_HINT_INTERVAL_MS - 1);
    await core.openRoom(client, "pickle-1");
    expect(warmHints()).toEqual([{ type: "warmSession", sessionId: "pickle-1" }]);

    vi.advanceTimersByTime(1);
    await core.openRoom(client, "pickle-1");
    expect(warmHints()).toHaveLength(2);
  });

  it("keeps rooms independent of each other", async () => {
    const client = phone();
    await core.openRoom(client, "pickle-1");
    await core.openRoom(client, "pickle-2");
    expect(warmHints().map((command) => command.sessionId)).toEqual(["pickle-1", "pickle-2"]);
  });

  it("sends none for the main room", async () => {
    await core.openRoom(phone(), MAIN_ROOM_ID);
    expect(warmHints()).toEqual([]);
  });

  it("sends none while the Mac is offline, and hints once it is back", async () => {
    connected = false;
    const client = phone();
    await core.openRoom(client, "pickle-1");
    expect(warmHints()).toEqual([]);
    connected = true;
    await core.openRoom(client, "pickle-1");
    expect(warmHints()).toHaveLength(1);
  });

  it("does not fail the room when the Host refuses the hint", async () => {
    failSend = true;
    await expect(core.openRoom(phone(), "pickle-1")).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(warmHints()).toHaveLength(1);
  });

  describe("an archived or not yet known Pickle", () => {
    function overlay(overrides: Partial<Omit<HubOverlay, "type">>): HubOverlay {
      return { type: "hub.overlay", activeSessionIds: [], archivedSessionIds: [], groups: [], folders: { pinned: [], recent: [] }, ...overrides };
    }

    it("sends none when the Mac's overlay lists the room as archived", async () => {
      core.hub.overlay = overlay({ archivedSessionIds: ["pickle-1"], activeSessionIds: ["pickle-2"] });
      await core.openRoom(phone(), "pickle-1");
      expect(warmHints()).toEqual([]);
      await core.openRoom(phone(), "pickle-2");
      expect(warmHints().map((command) => command.sessionId)).toEqual(["pickle-2"]);
    });

    it("sends none when the daemon's own snapshot says archived, even before an overlay arrived", async () => {
      projections.set("pickle-1", { archived: true });
      await core.openRoom(phone(), "pickle-1");
      expect(warmHints()).toEqual([]);
    });

    it("sends none when the state is unknown, and hints once the snapshot arrives", async () => {
      const client = phone();
      await core.openRoom(client, "pickle-3");
      expect(warmHints()).toEqual([]);
      projections.set("pickle-3", {});
      await core.openRoom(client, "pickle-3");
      expect(warmHints().map((command) => command.sessionId)).toEqual(["pickle-3"]);
    });

    it("hints again after a restore, because the archived open did not use up the interval", async () => {
      const client = phone();
      projections.set("pickle-1", { archived: true });
      await core.openRoom(client, "pickle-1");
      projections.set("pickle-1", { archived: false });
      await core.openRoom(client, "pickle-1");
      expect(warmHints()).toHaveLength(1);
    });
  });
});
