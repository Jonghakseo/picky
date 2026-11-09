/**
 * What a phone receives when the room list is rebuilt. A rebuild follows every projection frame of any
 * Pickle, a log line included, while the full list with the archive runs to hundreds of KB: an unchanged
 * list reaches no phone, and a phone that applies `rooms.update` gets only the rooms that changed.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore, type ClientHandle } from "./core.js";
import type { HubOverlay } from "./hub-link.js";
import type { PickyAgentSession } from "../protocol.js";
import type { RemoteRoom, RemoteServerMessage } from "../remote/protocol.js";

let supportDir: string;
let core: GatewayCore;
let projections: Map<string, PickyAgentSession>;

function pickle(id: string, overrides: Partial<PickyAgentSession> = {}): PickyAgentSession {
  return {
    id,
    title: `Pickle ${id}`,
    status: "completed",
    cwd: "/tmp/work",
    createdAt: "2026-11-09T10:00:00.000Z",
    updatedAt: "2026-11-09T10:00:00.000Z",
    messages: [{ id: `${id}-reply`, kind: "agent_text", text: "Done", createdAt: "2026-11-09T10:00:00.000Z" }],
    logs: [],
    ...overrides,
  } as PickyAgentSession;
}

function phone(roomUpdates: boolean): ClientHandle & { received: RemoteServerMessage[] } {
  const received: RemoteServerMessage[] = [];
  return { deviceId: "device-1", visible: true, openRooms: new Set<string>(), roomUpdates, received, send: (message) => received.push(message), close: () => {} };
}

function overlay(activeSessionIds: string[], groups: HubOverlay["groups"] = []): HubOverlay {
  return { type: "hub.overlay", activeSessionIds, archivedSessionIds: [], groups, folders: { pinned: [], recent: [] } };
}

function roomsOf(message: RemoteServerMessage | undefined): RemoteRoom[] {
  return message && (message.type === "rooms" || message.type === "rooms.update") ? message.rooms : [];
}

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-core-rooms-"));
  core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
  });
  projections = new Map([["pickle-1", pickle("pickle-1")], ["pickle-2", pickle("pickle-2")]]);
  vi.spyOn(core.daemons, "sessionIds").mockImplementation(() => [...projections.keys()]);
  vi.spyOn(core.daemons, "projection").mockImplementation((sessionId) => projections.get(sessionId));
  core.hub.overlay = overlay(["pickle-1", "pickle-2"]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  core.stop();
  await rm(supportDir, { recursive: true, force: true });
});

describe("publishing the room list to phones", () => {
  it("sends nothing when a rebuild changes nothing a phone shows, such as a new log line", () => {
    const updating = phone(true);
    const legacy = phone(false);
    core.addClient(updating);
    core.addClient(legacy);
    core.rebuildRooms();
    updating.received.length = 0;
    legacy.received.length = 0;

    projections.set("pickle-2", pickle("pickle-2", { logs: ["extension ui: setStatus"] }));
    core.rebuildRooms();
    core.rebuildRooms();

    expect(updating.received).toEqual([]);
    expect(legacy.received).toEqual([]);
  });

  it("sends a phone that applies updates only the rooms that changed, and the full list to one that does not", () => {
    const updating = phone(true);
    const legacy = phone(false);
    core.addClient(updating);
    core.addClient(legacy);
    core.rebuildRooms();
    updating.received.length = 0;
    legacy.received.length = 0;

    projections.set("pickle-2", pickle("pickle-2", { status: "running", updatedAt: "2026-11-09T10:05:00.000Z" }));
    core.rebuildRooms();

    expect(updating.received.map((message) => message.type)).toEqual(["rooms.update"]);
    expect(roomsOf(updating.received[0]).map((room) => [room.id, room.status])).toEqual([["pickle-2", "running"]]);
    expect(legacy.received.map((message) => message.type)).toEqual(["rooms"]);
    expect(roomsOf(legacy.received[0]).map((room) => room.id)).toEqual(["main", "pickle-1", "pickle-2"]);
  });

  it("sends the whole list when a room comes or goes, the dock order moves, or a group changes", () => {
    const updating = phone(true);
    core.addClient(updating);
    core.rebuildRooms();
    updating.received.length = 0;

    projections.set("pickle-3", pickle("pickle-3"));
    core.hub.overlay = overlay(["pickle-1", "pickle-2", "pickle-3"]);
    core.rebuildRooms();
    core.hub.overlay = overlay(["pickle-3", "pickle-1", "pickle-2"]);
    core.rebuildRooms();
    core.hub.overlay = overlay(["pickle-3", "pickle-1", "pickle-2"], [{ id: "group-1", name: "Release", color: "blue", memberIds: ["pickle-1"] }]);
    core.rebuildRooms();

    expect(updating.received.map((message) => message.type)).toEqual(["rooms", "rooms", "rooms"]);
    expect(roomsOf(updating.received[1]).map((room) => room.id)).toEqual(["main", "pickle-3", "pickle-1", "pickle-2"]);
  });
});
