import { EventEmitter } from "node:events";
import type { WebSocket } from "ws";
import { describe, expect, it } from "vitest";
import type { PickyCliCallerContext } from "../../domain/picky-cli-context.js";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import { CommandEnvelopeSchema } from "../../protocol.js";
import type { EventPayload } from "../slice-contract.js";
import { deviceControlCommandHandlers } from "./handlers.js";
import type { DeviceControlRequest, DeviceControlRunResult } from "./schema.js";

const callerContext: PickyCliCallerContext = { bindingId: "binding-1", sessionId: "pickle-1", piSessionId: "pi-1", generation: 0 };
const steps = [{ op: "snapshot", app: "com.apple.TextEdit" }];
const done: DeviceControlRunResult = { status: "completed", steps: [{ index: 0, op: "snapshot", dispatched: false, effect: "observed", retrySafe: true, elapsedMs: 1 }] };

function parse(command: Record<string, unknown>) {
  const parsed = CommandEnvelopeSchema.parse({ protocolVersion: PROTOCOL_VERSION, id: "cmd-1", ...command });
  if (parsed.type !== "runDeviceControl") throw new Error("Expected runDeviceControl");
  return parsed;
}

function harness(options: { turns?: Record<string, number>; remoteSessions?: string[]; validate?: (context: PickyCliCallerContext) => void; titles?: Record<string, string>; appConnected?: boolean; run?: (request: DeviceControlRequest, signal?: AbortSignal) => Promise<DeviceControlRunResult> } = {}) {
  const socket = new EventEmitter() as unknown as WebSocket;
  const requests: DeviceControlRequest[] = [];
  const sent: EventPayload[] = [];
  const handlers = deviceControlCommandHandlers({
    socket,
    deviceControl: {
      request: async (request, signal) => { requests.push(request); return options.run ? options.run(request, signal) : done; },
      complete: () => undefined,
      appConnected: () => options.appConnected ?? true,
    },
    validateCallerContext: options.validate ?? (() => undefined),
    sessionLabel: (sessionId) => options.titles?.[sessionId],
    callerTurn: (context) => options.turns?.[context.sessionId],
    isRemoteTurn: (sessionId) => options.remoteSessions?.includes(sessionId) ?? false,
    send: (_socket, event) => { sent.push(event); },
  });
  return { handlers, requests, sent, socket };
}

describe("device control command handlers", () => {
  it("fills the caller as an external CLI caller when no caller context travels with the command", async () => {
    const { handlers, requests, sent } = harness();

    await handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps } }));

    expect(requests).toEqual([{
      version: 1,
      caller: { surface: "cli", origin: "external" },
      steps,
      limits: { maxDurationMs: 60_000 },
    }]);
    expect(sent).toEqual([{ type: "deviceControlResult", commandId: "cmd-1", result: done }]);
  });

  it("passes an external caller's parent session hint through for the app, and drops it for a validated caller", async () => {
    const external = harness({ titles: { "pickle-1": "Release notes" } });
    await external.handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps }, parentSessionId: "pickle-1" }));
    expect(external.requests[0]?.caller).toEqual({ surface: "cli", origin: "external", parentSessionId: "pickle-1" });

    const validated = harness();
    await validated.handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps }, callerContext, parentSessionId: "pickle-2" }));
    expect(validated.requests[0]?.caller).toEqual({ surface: "cli", origin: "desktop", sessionId: "pickle-1" });
  });

  it("names a validated session as a desktop caller with its title, sending no label for an untitled one", async () => {
    const titled = harness({ titles: { "pickle-1": "Release notes" } });
    await titled.handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps, limits: { maxDurationMs: 90_000 } }, callerContext }));
    expect(titled.requests[0]).toMatchObject({
      caller: { surface: "cli", origin: "desktop", sessionId: "pickle-1", label: "Release notes" },
      limits: { maxDurationMs: 90_000 },
    });

    const untitled = harness();
    await untitled.handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps }, callerContext }));
    expect(untitled.requests[0]?.caller).toEqual({ surface: "cli", origin: "desktop", sessionId: "pickle-1" });
  });

  it("ignores a caller the client sends inside the request", async () => {
    const { handlers, requests } = harness();
    const forged = { surface: "tool", origin: "desktop", sessionId: "picky", label: "Picky" };

    await handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps, caller: forged, version: 1 } }));

    expect(requests[0]?.caller).toEqual({ surface: "cli", origin: "external" });
    expect(Object.keys(requests[0] ?? {}).sort()).toEqual(["caller", "limits", "steps", "version"]);
  });

  it("refuses a caller context the owning daemon does not recognize and never reaches the app", async () => {
    const { handlers, requests, sent } = harness({ validate: () => { throw new Error("This Picky session does not recognize the CLI caller context."); } });

    await expect(handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps }, callerContext }))).rejects.toThrow("does not recognize");
    expect(requests).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("accepts the main agent as a desktop caller named after its display name, with its task number", async () => {
    const mainContext: PickyCliCallerContext = { ...callerContext, sessionId: "picky" };
    const { handlers, requests, sent } = harness({ titles: { picky: "Pickle Boss" }, turns: { picky: 4 } });

    await handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps }, callerContext: mainContext, caller: "mainAgent" }));

    expect(requests[0]?.caller).toEqual({ surface: "cli", origin: "desktop", sessionId: "picky", label: "Pickle Boss", turn: 4 });
    expect(sent).toEqual([{ type: "deviceControlResult", commandId: "cmd-1", result: done }]);
  });

  it("stamps no task number for an external caller, a client's own claim, or a session that has not run yet", async () => {
    const external = harness({ turns: { "pickle-1": 2 } });
    await external.handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps, caller: { surface: "cli", origin: "desktop", turn: 9 } } }));
    expect(external.requests[0]?.caller).toEqual({ surface: "cli", origin: "external" });

    const fresh = harness();
    await fresh.handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps }, callerContext }));
    expect(fresh.requests[0]?.caller).not.toHaveProperty("turn");
  });

  it("stamps a main turn that came from the phone as a remote caller and still sends it to the app", async () => {
    const mainContext: PickyCliCallerContext = { ...callerContext, sessionId: "picky" };
    const { handlers, requests, sent } = harness({ remoteSessions: ["picky"], titles: { picky: "Pickle Boss" }, turns: { picky: 2 } });

    await handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps }, callerContext: mainContext }));

    expect(requests).toHaveLength(1);
    expect(requests[0]?.caller).toEqual({ surface: "cli", origin: "remote", sessionId: "picky", label: "Pickle Boss", turn: 2 });
    expect(sent).toEqual([{ type: "deviceControlResult", commandId: "cmd-1", result: done }]);
  });

  it("keeps a Pickle's run desktop while the main agent's turn is remote", async () => {
    const { handlers, requests } = harness({ remoteSessions: ["picky"] });

    await handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps }, callerContext }));

    expect(requests).toHaveLength(1);
    expect(requests[0]?.caller.origin).toBe("desktop");
  });

  it("aborts the run when the socket that started it closes, and stops listening once the run ends", async () => {
    let seen: AbortSignal | undefined;
    let finish: (result: DeviceControlRunResult) => void = () => undefined;
    const { handlers, socket } = harness({ run: (_request, signal) => { seen = signal; return new Promise((resolve) => { finish = resolve; }); } });

    const running = handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps } }));
    expect(seen?.aborted).toBe(false);
    socket.emit("close");
    expect(seen?.aborted).toBe(true);
    finish(done);
    await running;

    const ended = harness();
    await ended.handlers.runDeviceControl(parse({ type: "runDeviceControl", request: { steps } }));
    expect((ended.socket as unknown as EventEmitter).listenerCount("close")).toBe(0);
  });

  it("reports whether the app is connected", () => {
    const connected = harness({ appConnected: true });
    connected.handlers.getDeviceControlStatus({ protocolVersion: PROTOCOL_VERSION, id: "cmd-s", type: "getDeviceControlStatus" });
    expect(connected.sent).toEqual([{ type: "deviceControlStatus", commandId: "cmd-s", appConnected: true }]);

    const missing = harness({ appConnected: false });
    missing.handlers.getDeviceControlStatus({ protocolVersion: PROTOCOL_VERSION, id: "cmd-s", type: "getDeviceControlStatus" });
    expect(missing.sent).toEqual([{ type: "deviceControlStatus", commandId: "cmd-s", appConnected: false }]);
  });
});
