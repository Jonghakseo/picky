import { afterEach, describe, expect, it, vi } from "vitest";
import { PrimaryPickleAgentSettings } from "./pickle-agent-settings.js";
import type { UpstreamSocketHandlers } from "./upstream-link.js";

/** The primary's side of one connection: it answers `getCoreSettings` with whatever `settings` holds. */
interface PrimaryConnection {
  handlers: UpstreamSocketHandlers;
  sent: Array<{ type: string }>;
}

function snapshot(model: string, thinking: string): string {
  const settings = { "pickleAgent.model": model, "pickleAgent.thinkingLevel": thinking, "mainAgent.model": "ignored" };
  return JSON.stringify({ id: "event", protocolVersion: "x", type: "coreSettingsSnapshot", settings, unsetKeys: [], revision: 1 });
}

function setup(options: { answers?: boolean } = {}) {
  const connections: PrimaryConnection[] = [];
  let model = "provider/first";
  let thinking = "high";
  let port: number | undefined = 1000;
  const settings = new PrimaryPickleAgentSettings({
    connector: (_target, handlers) => {
      const connection: PrimaryConnection = { handlers, sent: [] };
      connections.push(connection);
      return {
        send: (text) => {
          const command = JSON.parse(text) as { type: string };
          connection.sent.push(command);
          if (command.type === "getCoreSettings" && options.answers !== false) handlers.onMessage(snapshot(model, thinking));
        },
        close: () => {},
      };
    },
    primaryPort: () => port,
    refreshTimeoutMs: 500,
  });
  const hello = JSON.stringify({ type: "hello" });
  return {
    settings,
    connections,
    connectPrimary: () => { settings.start(); connections.at(-1)?.handlers.onMessage(hello); },
    setValues: (nextModel: string, nextThinking: string) => { model = nextModel; thinking = nextThinking; },
    setPort: (next: number | undefined) => { port = next; },
  };
}

afterEach(() => { vi.useRealTimers(); });

describe("the Host's view of the primary's Pickle model and thinking level", () => {
  it("knows nothing until the primary has answered, then reads the model and thinking level from its first answer", () => {
    const { settings, connections } = setup();
    expect(settings.current()).toBeUndefined();
    settings.start();
    expect(settings.current()).toBeUndefined();
    connections[0]?.handlers.onMessage(JSON.stringify({ type: "hello" }));
    expect(connections[0]?.sent.map((command) => command.type)).toEqual(["getCoreSettings"]);
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high" });
  });

  it("treats an empty model and an automatic thinking level as not set", () => {
    const { settings, connectPrimary, setValues } = setup();
    setValues("  ", "automatic");
    connectPrimary();
    expect(settings.current()).toEqual({});
  });

  it("keeps the newest broadcast, and ignores the projection frames and garbage the primary also sends", () => {
    const { settings, connections, connectPrimary } = setup();
    connectPrimary();
    const handlers = connections[0]?.handlers as UpstreamSocketHandlers;
    handlers.onMessage(JSON.stringify({ type: "sessionProjectionTransaction", settings: { "pickleAgent.model": "wrong" } }));
    handlers.onMessage("not json at all");
    handlers.onMessage(JSON.stringify({ type: "coreSettingsSnapshot", settings: { "pickleAgent.model": 5 } }));
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high" });
    handlers.onMessage(snapshot("provider/second", "automatic"));
    expect(settings.current()).toEqual({ model: "provider/second" });
  });

  it("asks again when it has to reconnect, so a restarted primary's settings replace the old ones", () => {
    vi.useFakeTimers();
    const { settings, connections, connectPrimary, setValues } = setup();
    connectPrimary();
    setValues("provider/after-restart", "low");
    connections[0]?.handlers.onClose();
    vi.advanceTimersByTime(100);
    connections[1]?.handlers.onMessage(JSON.stringify({ type: "hello" }));
    expect(settings.current()).toEqual({ model: "provider/after-restart", thinkingLevel: "low" });
  });

  it("refresh waits for the primary's answer, so a change made a moment ago is in the value it returns", async () => {
    const { settings, connectPrimary, setValues } = setup();
    connectPrimary();
    setValues("provider/just-changed", "medium");
    await settings.refresh();
    expect(settings.current()).toEqual({ model: "provider/just-changed", thinkingLevel: "medium" });
  });

  it("refresh waits for a connection that is still opening, so the first Pickle after launch gets the primary's value", async () => {
    const { settings, connections } = setup();
    settings.start(); // no hello yet
    let done = false;
    const refreshed = settings.refresh().then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    connections[0]?.handlers.onMessage(JSON.stringify({ type: "hello" }));
    await refreshed;
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high" });
  });

  it("refresh gives up after its bound when the primary does not answer, and at once when there is no connection", async () => {
    vi.useFakeTimers();
    const silent = setup({ answers: false });
    silent.connectPrimary();
    let done = false;
    void silent.settings.refresh().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);

    const unconnected = setup();
    await expect(unconnected.settings.refresh()).resolves.toBeUndefined();
  });

  it("stops reading when the Host stops it", () => {
    const { settings, connections, connectPrimary } = setup();
    connectPrimary();
    settings.stop();
    connections[0]?.handlers.onMessage(snapshot("provider/late", "low"));
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high" });
  });
});
