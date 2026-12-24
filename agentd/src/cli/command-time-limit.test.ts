import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { SESSION_COMMAND_CLASSES } from "../host/command-classes.js";
import { DEFAULT_RELAY_TIMING } from "../host/session-relay-timing.js";
import { PICKLE_CREATION_TIMEOUT_MS } from "../server.js";
import { commandTimeLimitMs } from "./command-time-limit.js";
import { runFakeCli, session, sessionHandlers } from "./__tests__/fake-cli-deps.js";
import { registerPickleInputCommands } from "./pickle-cli.js";
import { sendCommand } from "./ws-client.js";

describe("the time a command waits", () => {
  it("is longer than the Host holds it for a child that starts", () => {
    const waits = Object.entries(SESSION_COMMAND_CLASSES).filter(([, commandClass]) => commandClass === "runtime" || commandClass === "record").map(([type]) => type);
    expect(waits).toContain("setPickleArchived");
    for (const type of waits) expect(commandTimeLimitMs({ type, sessionId: "s1" }), type).toBeGreaterThan(DEFAULT_RELAY_TIMING.childStartingHoldMs);
  });

  it("is longer than the Host takes to create a Pickle, or to give up on it", () => {
    expect(commandTimeLimitMs({ type: "createPickleFromExternal" })).toBeGreaterThan(PICKLE_CREATION_TIMEOUT_MS);
  });

  it("is longer than the Host looks for a complete list", () => {
    expect(commandTimeLimitMs({ type: "listPickles" })).toBeGreaterThan(DEFAULT_RELAY_TIMING.listConsistencyMs);
  });

  it("stays ten seconds for a command that waits for nothing", () => {
    expect(commandTimeLimitMs({ type: "listAlarms" })).toBe(10_000);
  });
});

describe("a Pickle whose child takes 12 s to start", () => {
  let server: WebSocketServer | undefined;
  afterEach(() => {
    vi.useRealTimers();
    for (const client of server?.clients ?? []) client.terminate();
    server?.close();
    server = undefined;
  });

  it("answers a restore the CLI is still waiting for", async () => {
    let answer!: () => void;
    const received = new Promise<void>((resolve) => {
      server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      server.on("connection", (socket) => socket.on("message", (data) => {
        const { id } = JSON.parse(String(data)) as { id: string };
        answer = () => socket.send(JSON.stringify({ type: "ack", commandId: id }));
        resolve();
      }));
    });
    await new Promise<void>((resolve) => { server!.once("listening", resolve); });
    const { port } = server!.address() as { port: number };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const restored = sendCommand({ url: `ws://127.0.0.1:${port}`, token: "t", port, appSupportDir: "/support" }, { type: "setPickleArchived", sessionId: "s1", archived: false }, { matchEvent: (event) => (event.type === "ack" ? event : null) });
    restored.catch(() => {});
    await received;
    await vi.advanceTimersByTimeAsync(12_000);
    answer();
    await expect(restored).resolves.toMatchObject({ type: "ack" });
  });
});

it("gives messages to a Pickle no shorter limit of their own", async () => {
  const pickle = session({ id: "s1" });
  for (const argv of [["pickle-followup", "s1", "go on"], ["pickle-steer", "s1", "left"], ["pickle-abort", "s1"]]) {
    const result = await runFakeCli(registerPickleInputCommands, argv, { ...sessionHandlers([pickle]), controlPickle: () => ({ type: "pickleSessionUpdated", session: pickle }) });
    expect(result.error ?? result.failure).toBeUndefined();
    expect(result.frames.at(-1)).toMatchObject({ type: "controlPickle", sessionId: "s1" });
    expect(result.sendOptions.at(-1)?.timeoutMs, argv[0]).toBeUndefined();
  }
});
