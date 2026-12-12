/**
 * A retry under way is live state a phone cannot read from the projection, so the gateway tells the phones that
 * have the room open: when it starts or ends, and again to a phone that opens the room in the middle of it.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGatewayConfig } from "./config.js";
import { GatewayCore, type ClientHandle } from "./core.js";
import type { DaemonPoolListener } from "./daemon-pool.js";
import type { PickyAgentSession } from "../protocol.js";
import type { RemoteAutoRetry, RemoteServerMessage } from "../remote/protocol.js";

let supportDir: string;
let core: GatewayCore;

const retry: RemoteAutoRetry = { attempt: 1, maxAttempts: 3, errorCode: "529", errorMessage: "overloaded" };

beforeEach(async () => {
  supportDir = await mkdtemp(join(tmpdir(), "picky-core-retry-"));
  core = new GatewayCore({
    config: parseGatewayConfig({ env: { PICKY_GATEWAY_HUB_TOKEN: "hub-token", PICKY_APP_SUPPORT_DIR: supportDir }, entryDir: join(supportDir, "dist", "gateway") }),
  });
  vi.spyOn(core.daemons, "projection").mockImplementation(() => ({ id: "pickle-1", status: "running", logs: [] }) as unknown as PickyAgentSession);
  vi.spyOn(core.daemons, "entry").mockImplementation(() => ({ state: {} as never, epoch: "e1", revision: 3, complete: true, contentVersion: 1, toolsComplete: true }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  core.stop();
  await rm(supportDir, { recursive: true, force: true });
});

function phone(openRooms: string[]): ClientHandle & { received: RemoteServerMessage[] } {
  const received: RemoteServerMessage[] = [];
  return { deviceId: "device-1", visible: true, openRooms: new Set(openRooms), received, send: (message) => received.push(message), close: () => {} };
}

/** What the daemon pool reports; the pool itself is covered by daemon-pool.test.ts. */
function poolListener(): DaemonPoolListener {
  return (core.daemons as unknown as { listener: DaemonPoolListener }).listener;
}

describe("session.autoRetry", () => {
  it("reaches only the phones that have the room open, and says when the retry is over", () => {
    const watching = phone(["pickle-1"]);
    const elsewhere = phone(["pickle-2"]);
    core.addClient(watching);
    core.addClient(elsewhere);

    poolListener().onAutoRetry("pickle-1", retry);
    poolListener().onAutoRetry("pickle-1", undefined);

    expect(watching.received).toEqual([
      { type: "session.autoRetry", sessionId: "pickle-1", retry },
      { type: "session.autoRetry", sessionId: "pickle-1" },
    ]);
    expect(elsewhere.received).toEqual([]);
  });

  it("tells a phone that opens the room mid-retry, right after the snapshot", () => {
    vi.spyOn(core.daemons, "autoRetry").mockImplementation((sessionId) => (sessionId === "pickle-1" ? retry : undefined));
    const late = phone([]);

    core.sendSessionSnapshot(late, "pickle-1");
    core.sendSessionSnapshot(late, "pickle-2");

    expect(late.received.map((message) => message.type)).toEqual(["session.snapshot", "session.autoRetry", "session.snapshot"]);
  });
});
