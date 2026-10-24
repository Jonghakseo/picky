/**
 * A phone's message to an archived Pickle. The daemon refuses it, but a forwarded command is a runtime command: the
 * Host starts the Pickle's child first, and an archived Pickle's child is never idle-released. So the gateway
 * refuses it before it reaches the Host, and still forwards everything it cannot be sure is archived.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { executeCommand } from "./command-executor.js";
import { GatewayCore } from "./core.js";
import type { DaemonLink } from "./daemon-link.js";
import type { HubOverlay } from "./hub-link.js";
import type { PickyAgentSession } from "../protocol.js";
import type { RemoteCommand } from "../remote/protocol.js";

let supportDir: string;
let core: GatewayCore;
let sent: Array<{ type: string; sessionId?: string }>;
let projections: Map<string, Partial<PickyAgentSession>>;

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-core-archived-send-"));
  core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
  });
  sent = [];
  projections = new Map();
  vi.spyOn(core.daemons, "projection").mockImplementation((sessionId) => projections.get(sessionId) as PickyAgentSession | undefined);
  vi.spyOn(core.hub, "connected", "get").mockReturnValue(true);
  const host = { send: async (command: { type: string; sessionId?: string }) => { sent.push(command); } } as unknown as DaemonLink;
  vi.spyOn(core.daemons, "host").mockReturnValue(host);
  core.hub.overlay = { type: "hub.overlay", activeSessionIds: ["active"], archivedSessionIds: ["archived"], groups: [], folders: { pinned: [], recent: [] } } satisfies HubOverlay;
  projections.set("active", {});
  projections.set("archived", { archived: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  core.stop();
  await rm(supportDir, { recursive: true, force: true });
});

function phoneSends(command: RemoteCommand): Promise<unknown> {
  return executeCommand(core.commandContext(), "device-1", command, "cmd-1");
}

const message = (sessionId: string): RemoteCommand => ({ type: "session.send", sessionId, text: "hello", kind: "followUp" });
const scheduled = (sessionId: string): RemoteCommand => ({ type: "session.schedule", sessionId, text: "later", delayMs: 60_000 });

describe("a phone's message to an archived Pickle", () => {
  it.each([["send", message], ["schedule", scheduled]])("is refused with the daemon's text and never reaches the Host (%s)", async (_name, build) => {
    await expect(phoneSends(build("archived"))).rejects.toMatchObject({ code: "rejected", message: "Cannot send input to an archived session" });
    expect(sent).toEqual([]);
  });

  it("is refused when only the daemon's own snapshot says archived", async () => {
    core.hub.overlay = undefined;
    await expect(phoneSends(message("archived"))).rejects.toMatchObject({ code: "rejected" });
    expect(sent).toEqual([]);
  });

  it.each([["send", message], ["schedule", scheduled]])("is forwarded for an active Pickle (%s)", async (_name, build) => {
    await phoneSends(build("active"));
    expect(sent.map((command) => command.sessionId)).toEqual(["active"]);
  });

  it("is forwarded when the gateway does not know the Pickle yet, so the daemon still decides", async () => {
    await phoneSends(message("unknown"));
    expect(sent.map((command) => command.sessionId)).toEqual(["unknown"]);
  });

  it("does not hold back a restore, the way back to a room that takes messages", async () => {
    await phoneSends({ type: "session.archive", sessionId: "archived", archived: false });
    expect(sent).toEqual([{ type: "setPickleArchived", sessionId: "archived", archived: false }]);
  });
});
