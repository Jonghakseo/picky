import { afterEach, describe, expect, it, vi } from "vitest";
import { PrimaryClientLink, type PickleCreationHandler } from "./primary-client-link.js";
import type { UpstreamSocketHandlers } from "./upstream-link.js";

/** The primary's side of one connection: it answers `getCoreSettings` with whatever `settings` holds. */
interface PrimaryConnection {
  handlers: UpstreamSocketHandlers;
  sent: Array<Record<string, unknown> & { type: string }>;
}

function snapshot(model: string, thinking: string, extra: Record<string, unknown> = {}): string {
  const settings = { "pickleAgent.model": model, "pickleAgent.thinkingLevel": thinking, "mainAgent.model": "ignored", ...extra };
  return JSON.stringify({ id: "event", protocolVersion: "x", type: "coreSettingsSnapshot", settings, unsetKeys: [], revision: 1 });
}

function setup(options: { answers?: boolean; createPickle?: PickleCreationHandler; log?: (event: string) => void } = {}) {
  const connections: PrimaryConnection[] = [];
  let model = "provider/first";
  let thinking = "high";
  let port: number | undefined = 1000;
  const settings = new PrimaryClientLink({
    connector: (_target, handlers) => {
      const connection: PrimaryConnection = { handlers, sent: [] };
      connections.push(connection);
      return {
        send: (text) => {
          const command = JSON.parse(text) as PrimaryConnection["sent"][number];
          connection.sent.push(command);
          if (command.type === "getCoreSettings" && options.answers !== false) handlers.onMessage(snapshot(model, thinking));
        },
        close: () => {},
      };
    },
    primaryPort: () => port,
    ...(options.createPickle ? { createPickle: options.createPickle } : {}),
    ...(options.log ? { log: options.log } : {}),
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

  it("reads the new-Pickle completion notification defaults from the same snapshots, and knows none until the primary reports them", () => {
    const { settings, connections, connectPrimary } = setup();
    connectPrimary();
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high" });
    const handlers = connections[0]?.handlers as UpstreamSocketHandlers;
    handlers.onMessage(snapshot("provider/first", "high", {
      "notifications.newPicklesNotifyMainOnCompletion": true,
      "notifications.newPicklesNotifyMacOSOnCompletion": false,
    }));
    expect(settings.current()).toEqual({ model: "provider/first", thinkingLevel: "high", notifyMainOnCompletion: true, notifyMacOSOnCompletion: false });
  });

  it("reads the notification defaults even when the snapshot carries no model or thinking level", () => {
    const { settings, connections, connectPrimary } = setup({ answers: false });
    connectPrimary();
    const handlers = connections[0]?.handlers as UpstreamSocketHandlers;
    handlers.onMessage(JSON.stringify({
      type: "coreSettingsSnapshot",
      settings: { "notifications.newPicklesNotifyMainOnCompletion": true, "notifications.newPicklesNotifyMacOSOnCompletion": false },
    }));
    expect(settings.current()).toEqual({ notifyMainOnCompletion: true, notifyMacOSOnCompletion: false });
  });

  it("says once, until it reads them again, that the notification defaults could not be read", async () => {
    vi.useFakeTimers();
    const logged: string[] = [];
    const { connections, connectPrimary } = setup({ log: (event) => logged.push(event) });
    connectPrimary(); // the primary answers with a snapshot that carries no notification defaults
    const handlers = connections[0]?.handlers as UpstreamSocketHandlers;
    handlers.onMessage(snapshot("provider/first", "high"));
    expect(logged).toHaveLength(1);

    handlers.onMessage(snapshot("provider/first", "high", {
      "notifications.newPicklesNotifyMainOnCompletion": true,
      "notifications.newPicklesNotifyMacOSOnCompletion": true,
    }));
    expect(logged).toHaveLength(1);
    handlers.onMessage(snapshot("provider/first", "high"));
    expect(logged).toHaveLength(2);

    // A primary that does not answer within the bound leaves the defaults unknown as well.
    const silentLogged: string[] = [];
    const silent = setup({ answers: false, log: (event) => silentLogged.push(event) });
    silent.connectPrimary();
    const refreshed = silent.settings.refresh();
    await vi.advanceTimersByTimeAsync(500);
    await refreshed;
    expect(silentLogged).toHaveLength(1);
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

describe("the Host's client link to the primary", () => {
  const creationRequest = (fields: Record<string, unknown> = {}): string => JSON.stringify({
    id: "event-1", protocolVersion: "x", type: "pickleCreationRequested", requestId: "creation-1",
    context: { id: "context-1", cwd: "/work" }, title: "Review", instructions: "Look", cwd: "/work", notifyMainOnCompletion: true, notifyMacOSOnCompletion: false,
    ...fields,
  });

  it("registers as a core client that holds pickleCreation on every connection, before it asks for the settings", () => {
    vi.useFakeTimers();
    const { connections, connectPrimary } = setup({ createPickle: async () => ({ sessionId: "s", title: "t" }) });
    connectPrimary();
    expect(connections[0]?.sent.map((command) => command.type)).toEqual(["registerAppCapabilities", "getCoreSettings"]);
    expect(connections[0]?.sent[0]).toMatchObject({ capabilities: ["pickleCreation"], profile: "core" });

    // A primary that restarted knows nothing of the earlier registration.
    connections[0]?.handlers.onClose();
    vi.advanceTimersByTime(100);
    connections[1]?.handlers.onMessage(JSON.stringify({ type: "hello" }));
    expect(connections[1]?.sent.map((command) => command.type)).toEqual(["registerAppCapabilities", "getCoreSettings"]);
  });

  it("registers nothing when it has no way to create a Pickle", () => {
    const { connections, connectPrimary } = setup();
    connectPrimary();
    expect(connections[0]?.sent.map((command) => command.type)).toEqual(["getCoreSettings"]);
  });

  it("hands the primary's request to the creator and answers it with the session the creator made", async () => {
    const created: unknown[] = [];
    const { connections, connectPrimary } = setup({
      createPickle: async (request) => {
        created.push(request);
        return { sessionId: "session-new", title: "Review", cwd: "/work", session: { id: "session-new", title: "Review", status: "running" } as never };
      },
    });
    connectPrimary();

    connections[0]?.handlers.onMessage(creationRequest());
    await vi.waitFor(() => expect(connections[0]?.sent.at(-1)?.type).toBe("completePickleCreation"));

    expect(created).toEqual([{ context: { id: "context-1", cwd: "/work" }, title: "Review", instructions: "Look", cwd: "/work", notifyMainOnCompletion: true, notifyMacOSOnCompletion: false }]);
    expect(connections[0]?.sent.at(-1)).toMatchObject({ requestId: "creation-1", createdSessionId: "session-new", title: "Review", cwd: "/work", session: { id: "session-new" } });
  });

  it("passes a blank Pickle's request on as empty, and answers a creation that failed with its reason", async () => {
    const created: unknown[] = [];
    const { connections, connectPrimary } = setup({ createPickle: async (request) => { created.push(request); throw new Error("The daemon for this session could not be started: boom"); } });
    connectPrimary();

    connections[0]?.handlers.onMessage(creationRequest({ title: undefined, instructions: undefined, empty: true }));
    await vi.waitFor(() => expect(connections[0]?.sent.at(-1)?.type).toBe("completePickleCreation"));

    expect(created).toMatchObject([{ empty: true }]);
    expect(connections[0]?.sent.at(-1)).toMatchObject({ requestId: "creation-1", errorMessage: "The daemon for this session could not be started: boom" });
    expect(connections[0]?.sent.at(-1)).not.toHaveProperty("createdSessionId");
  });
});

describe("the user's default Pickle folder", () => {
  const withFolder = (folder: unknown): string => JSON.stringify({ id: "event", protocolVersion: "x", type: "coreSettingsSnapshot", settings: { "pickleAgent.model": "", "pickleAgent.thinkingLevel": "automatic", "pickleAgent.defaultCwd": folder }, unsetKeys: [], revision: 1 });

  it("is reported the first time it is read and whenever it changes, and not again while it stays the same", () => {
    const folders: string[] = [];
    const connections: Array<{ onMessage: (text: string) => void }> = [];
    const link = new PrimaryClientLink({
      connector: (_target, handlers) => { connections.push(handlers); return { send: () => {}, close: () => {} }; },
      primaryPort: () => 1000,
      onDefaultCwd: (cwd) => { folders.push(cwd); },
    });
    link.start();
    connections[0]!.onMessage(JSON.stringify({ type: "hello" }));

    connections[0]!.onMessage(withFolder("/work/one"));
    connections[0]!.onMessage(withFolder("/work/one"));
    connections[0]!.onMessage(withFolder("/work/two"));
    // A snapshot with no usable folder changes nothing.
    connections[0]!.onMessage(withFolder("  "));
    connections[0]!.onMessage(withFolder(7));

    expect(folders).toEqual(["/work/one", "/work/two"]);
  });
});
