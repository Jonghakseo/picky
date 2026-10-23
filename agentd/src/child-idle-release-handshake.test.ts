/**
 * A Pickle child asks its holder (the Host's link) whether it may release itself, and an approval is also the commit. A composed child
 * daemon (mock runtime with async tracking, real server, real supervisor) with a WebSocket standing in for the Host, on short thresholds.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { composeAgentdServices, type AgentdConfig } from "./bootstrap.js";
import { PROTOCOL_VERSION, type PickyContextPacket } from "./protocol.js";

const SESSION = "pickle-1";
const TOKEN = "idle-handshake";

type Frame = Record<string, unknown> & { type: string };

class Peer {
  readonly frames: Frame[] = [];
  private constructor(readonly ws: WebSocket) { ws.on("message", (data) => this.frames.push(JSON.parse(String(data)) as Frame)); }

  static async open(port: number): Promise<Peer> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}?token=${TOKEN}`);
    await once(ws, "open");
    return new Peer(ws);
  }

  send(body: Record<string, unknown>): string {
    const id = `cmd-${Math.random().toString(36).slice(2)}`;
    this.ws.send(JSON.stringify({ id, protocolVersion: PROTOCOL_VERSION, ...body }));
    return id;
  }

  async waitFor(predicate: (frame: Frame) => boolean, timeoutMs = 5_000): Promise<Frame> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.frames.find(predicate);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`no matching frame; saw ${this.frames.map((frame) => frame.type).join(", ")}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  /** The request ids the child asked the Host to decide, in order. */
  requests(): string[] { return this.frames.filter((frame) => frame.type === "pickleIdleReleaseRequested").map((frame) => String(frame.requestId)); }
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function childDaemon(thresholdMs = 60) {
  const dir = mkdtempSync(join(tmpdir(), "picky-idle-handshake-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const config: AgentdConfig = {
    mode: "child", port: 0, token: TOKEN, appSupportDir: dir, defaultCwd: dir, mainAgentCwd: dir, mainAgentThinkingLevel: "medium",
    useMockRuntime: true, mockAsyncTracking: true, sessionId: SESSION, sessionCwd: dir,
    childIdleReleaseMs: thresholdMs, childViewIdleReleaseMs: thresholdMs,
  };
  const services = composeAgentdServices(config, { stabilizeCwd: () => ({ ok: true, cwd: dir }) });
  const exits: boolean[] = [];
  services.onRuntimeReleaseReplied((committed) => { exits.push(committed); });
  await services.supervisor.load();
  const port = await services.server.start();
  cleanups.push(async () => { services.childIdle?.stop(); await services.server.stop(); await services.supervisor.drainWrites(3_000); });
  const context: PickyContextPacket = { id: "context", source: "text", capturedAt: new Date().toISOString(), cwd: dir, screenshots: [], inkMarks: [], warnings: [] };
  await services.supervisor.createEmptyPickleSession(context);
  const host = await Peer.open(port);
  cleanups.push(() => host.ws.close());
  host.send({ type: "registerAppCapabilities", capabilities: ["pickleIdleRelease"], profile: "core" });
  await host.waitFor((frame) => frame.type === "ack");
  services.childIdle!.start();
  return { services, exits, host, port };
}

describe("a child daemon's idle release handshake", () => {
  it("asks the Host once the Pickle has been quiet, and an approval fences the session, acks, and only then exits", async () => {
    const { services, exits, host } = await childDaemon();
    const request = await host.waitFor((frame) => frame.type === "pickleIdleReleaseRequested");
    expect(request).toMatchObject({ sessionId: SESSION, viewedOnly: true });

    const commandId = host.send({ type: "completePickleIdleRelease", requestId: request.requestId, approved: true });
    const reply = await host.waitFor((frame) => frame.commandId === commandId);

    expect(reply.type).toBe("ack");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(exits).toEqual([true]);
    expect(services.supervisor.asyncControls.releaseCommitted(SESSION)).toBe(true);
    // Fenced: a command for the session is refused from here on, as after an archive release.
    await expect(services.supervisor.asyncControls.input(SESSION, async () => undefined)).rejects.toThrow(/release committed/);
  });

  it("refuses an approval that comes after the Pickle was used, and stays up", async () => {
    const { services, exits, host } = await childDaemon();
    const request = await host.waitFor((frame) => frame.type === "pickleIdleReleaseRequested");

    // A command for the session reaches the child between its request and the approval (here, on another connection).
    const user = await Peer.open((services.server as unknown as { httpServer: { address(): { port: number } } }).httpServer.address().port);
    cleanups.push(() => user.ws.close());
    user.send({ type: "markSessionRead", sessionId: SESSION });
    await user.waitFor((frame) => frame.type === "ack");

    const commandId = host.send({ type: "completePickleIdleRelease", requestId: request.requestId, approved: true });
    const reply = await host.waitFor((frame) => frame.commandId === commandId);

    expect(reply).toMatchObject({ type: "error", message: expect.stringContaining("used after the request") });
    expect(exits).toEqual([]);
    expect(services.supervisor.asyncControls.releaseCommitted(SESSION)).toBe(false);
    expect(services.supervisor.asyncControls.idleReleaseBlocker(SESSION)).toBeUndefined();
  });

  it("is not kept awake by the daemon's own writes: a title refresh or a projection save is not activity", async () => {
    const started = Date.now();
    const { services, host } = await childDaemon(400);
    const internal = services.supervisor as unknown as { patch(id: string, patch: Record<string, unknown>): Promise<void> };
    const writes = setInterval(() => { void internal.patch(SESSION, { lastSummary: `internal write at ${Date.now()}` }); }, 50);
    cleanups.push(() => clearInterval(writes));

    await host.waitFor((frame) => frame.type === "pickleIdleReleaseRequested", 3_000);
    expect(Date.now() - started).toBeLessThan(1_500);
    clearInterval(writes);
  });

  it("asks again a threshold after the Host denied the release", async () => {
    const { exits, host } = await childDaemon();
    const first = await host.waitFor((frame) => frame.type === "pickleIdleReleaseRequested");
    host.send({ type: "completePickleIdleRelease", requestId: first.requestId, approved: false });

    await vi_waitFor(() => host.requests().length >= 2);
    expect(host.requests()[1]).not.toBe(first.requestId);
    expect(exits).toEqual([]);
  });

  it("refuses a client's copy of the Host's answer: it names a request that was not asked of it", async () => {
    const { services, exits, host, port } = await childDaemon();
    const request = await host.waitFor((frame) => frame.type === "pickleIdleReleaseRequested");
    const app = await Peer.open(port);
    cleanups.push(() => app.ws.close());

    const commandId = app.send({ type: "completePickleIdleRelease", requestId: request.requestId, approved: true });
    const reply = await app.waitFor((frame) => frame.commandId === commandId);

    expect(reply).toMatchObject({ type: "error", message: expect.stringContaining("Unknown idle release request") });
    expect(exits).toEqual([]);
    expect(services.supervisor.asyncControls.releaseCommitted(SESSION)).toBe(false);
  });
});

async function vi_waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
