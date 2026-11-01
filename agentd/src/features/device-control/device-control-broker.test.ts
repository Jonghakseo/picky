import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeviceControlBroker } from "./device-control-broker.js";
import type { DeviceControlRequest, DeviceControlRunResult } from "./schema.js";

const app = { name: "app" } as unknown as WebSocket;
const otherApp = { name: "other" } as unknown as WebSocket;

const request: DeviceControlRequest = {
  version: 1,
  caller: { surface: "cli", origin: "external" },
  steps: [{ op: "snapshot", app: "com.apple.TextEdit" }, { op: "confirm", label: "Go" }],
  limits: { maxDurationMs: 60_000 },
};

const completed: DeviceControlRunResult = {
  status: "completed",
  steps: [{ index: 0, op: "snapshot", dispatched: false, effect: "observed", retrySafe: true, elapsedMs: 5, snapshot: "w1:s00000001:1 window" }],
};

function harness(initialApp: WebSocket | null = app) {
  const recipient: WebSocket | undefined = initialApp ?? undefined;
  const sent: Array<{ ws: WebSocket; requestId: string; request: DeviceControlRequest }> = [];
  const cancelled: Array<{ ws: WebSocket; requestId: string }> = [];
  const turnsEnded: Array<{ ws: WebSocket; sessionId: string }> = [];
  const broker = new DeviceControlBroker({
    firstDeviceControlApp: () => recipient,
    send: (ws, event) => {
      if (event.type === "deviceControlCancelled") cancelled.push({ ws, requestId: event.requestId });
      else if (event.type === "deviceControlTurnEnded") turnsEnded.push({ ws, sessionId: event.sessionId });
      else sent.push({ ws, requestId: event.requestId, request: event.request });
    },
  });
  return { broker, sent, cancelled, turnsEnded };
}

describe("DeviceControlBroker", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("sends the request to the app socket and resolves with the result that same socket completes", async () => {
    const { broker, sent } = harness();
    const pending = broker.request(request);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ ws: app, request });
    broker.complete(app, { requestId: sent[0]!.requestId, result: completed });

    await expect(pending).resolves.toEqual(completed);
  });

  it("ends as refused with app_unavailable when no app holds the capability", async () => {
    const { broker, sent } = harness(null);

    expect(broker.appConnected()).toBe(false);
    const result = await broker.request(request);

    expect(sent).toEqual([]);
    expect(result.status).toBe("refused");
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]).toMatchObject({ index: 0, op: "snapshot", dispatched: false, effect: "refused", evidence: "request_refused", next: "app_unavailable", retrySafe: true });
  });

  it("ends as refused with app_unavailable when the app disconnects mid-run, and ignores other sockets' disconnects", async () => {
    const { broker, sent } = harness();
    const pending = broker.request(request);

    broker.rejectForApp(otherApp);
    broker.rejectForApp(app);

    const result = await pending;
    expect(result).toMatchObject({ status: "refused", steps: [{ next: "app_unavailable" }] });
    expect(() => broker.complete(app, { requestId: sent[0]!.requestId, result: completed })).not.toThrow();
  });

  it("refuses every pending run when the daemon stops", async () => {
    const { broker } = harness();
    const first = broker.request(request);
    const second = broker.request(request);

    broker.rejectAll();

    await expect(first).resolves.toMatchObject({ status: "refused" });
    await expect(second).resolves.toMatchObject({ status: "refused" });
  });

  it("does not let a socket that was not asked complete the request", async () => {
    const { broker, sent } = harness();
    const pending = broker.request(request);
    let settled = false;
    void pending.then(() => { settled = true; });

    broker.complete(otherApp, { requestId: sent[0]!.requestId, result: completed });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    broker.complete(app, { requestId: sent[0]!.requestId, result: completed });
    await expect(pending).resolves.toEqual(completed);
  });

  it("turns a result that does not match the contract into a refused result that says so", async () => {
    const { broker, sent } = harness();
    const pending = broker.request(request);

    broker.complete(app, { requestId: sent[0]!.requestId, result: { status: "completed", steps: [{ index: 0, op: "snapshot", effect: "great" }] } });

    const result = await pending;
    expect(result.status).toBe("refused");
    expect(result.steps[0]).toMatchObject({ next: "app_unavailable", effect: "refused" });
    expect(result.steps[0]?.detail).toContain("could not read");
  });

  it("stops with a retry-unsafe result once maxDurationMs plus the approval wait has passed", async () => {
    const { broker } = harness();
    const pending = broker.request({ ...request, limits: { maxDurationMs: 10_000 } });

    await vi.advanceTimersByTimeAsync(10_000 + 120_000 - 1);
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.status).toBe("stopped");
    expect(result.steps[0]).toMatchObject({ next: "observe_before_retry", retrySafe: false });
  });

  it("tells the app to stop the run when its own deadline passes, and ignores the app's late answer without an error", async () => {
    const { broker, sent, cancelled } = harness();
    const pending = broker.request({ ...request, limits: { maxDurationMs: 10_000 } });

    await vi.advanceTimersByTimeAsync(10_000 + 120_000);
    await expect(pending).resolves.toMatchObject({ status: "stopped" });

    expect(cancelled).toEqual([{ ws: app, requestId: sent[0]!.requestId }]);
    expect(() => broker.complete(app, { requestId: sent[0]!.requestId, result: completed })).not.toThrow();
  });

  it("tells the app to stop the run when the client that started it goes away", async () => {
    const { broker, sent, cancelled } = harness();
    const gone = new AbortController();
    const pending = broker.request(request, gone.signal);
    expect(cancelled).toEqual([]);

    gone.abort();

    await expect(pending).resolves.toMatchObject({ status: "stopped" });
    expect(cancelled).toEqual([{ ws: app, requestId: sent[0]!.requestId }]);
  });

  it("does not cancel a run that already finished when its client goes away", async () => {
    const { broker, sent, cancelled } = harness();
    const gone = new AbortController();
    const pending = broker.request(request, gone.signal);
    broker.complete(app, { requestId: sent[0]!.requestId, result: completed });
    await pending;

    gone.abort();

    expect(cancelled).toEqual([]);
  });

  it("ignores a completion for a request it does not know", () => {
    const { broker } = harness();
    expect(() => broker.complete(app, { requestId: "device-control-unknown", result: completed })).not.toThrow();
  });

  describe("cancelSession", () => {
    const sessionRequest = (sessionId: string): DeviceControlRequest => ({ ...request, caller: { surface: "cli", origin: "desktop", sessionId, turn: 1 } });

    it("stops only that session's runs, tells the app, and leaves other sessions and external callers running", async () => {
      const { broker, sent, cancelled } = harness();
      const first = broker.request(sessionRequest("pickle-1"));
      const second = broker.request(sessionRequest("pickle-1"));
      const other = broker.request(sessionRequest("pickle-2"));
      const external = broker.request(request);

      broker.cancelSession("pickle-1");

      expect(cancelled.map((entry) => entry.requestId).sort()).toEqual([sent[0]!.requestId, sent[1]!.requestId].sort());
      for (const result of await Promise.all([first, second])) {
        expect(result.status).toBe("stopped");
        expect(result.steps[0]).toMatchObject({ effect: "partial", next: "cancelled", retrySafe: false });
      }
      broker.complete(app, { requestId: sent[2]!.requestId, result: completed });
      broker.complete(app, { requestId: sent[3]!.requestId, result: completed });
      await expect(other).resolves.toEqual(completed);
      await expect(external).resolves.toEqual(completed);
    });

    it("does nothing for a session with no run in flight, including one that already finished", async () => {
      const { broker, sent, cancelled } = harness();
      const run = broker.request(sessionRequest("picky"));
      broker.complete(app, { requestId: sent[0]!.requestId, result: completed });
      await run;

      broker.cancelSession("picky");
      broker.cancelSession("never-seen");

      expect(cancelled).toEqual([]);
    });
  });

  it("tells the app once when a session that ran device control ends its turn, and never for sessions that did not", async () => {
    const { broker, sent, turnsEnded } = harness();
    const pending = broker.request({ ...request, caller: { ...request.caller, sessionId: "pickle-1" } });
    broker.complete(app, { requestId: sent[0]!.requestId, result: completed });
    await pending;

    broker.sessionTurnEnded("pickle-2");
    broker.sessionTurnEnded("pickle-1");
    broker.sessionTurnEnded("pickle-1");

    expect(turnsEnded).toEqual([{ ws: app, sessionId: "pickle-1" }]);
  });

  it("ends the waiting turn too when the session's turn is cancelled", () => {
    const { broker, cancelled, turnsEnded } = harness();
    void broker.request({ ...request, caller: { ...request.caller, sessionId: "picky" } });

    broker.cancelSession("picky");

    expect(cancelled).toHaveLength(1);
    expect(turnsEnded).toEqual([{ ws: app, sessionId: "picky" }]);
  });
});
