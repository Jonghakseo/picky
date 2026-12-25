/** The fixtures the Mac app, the Host, and the gateway share, played through client-core's own fold. */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { materializeSessionProjection } from "@src/domain/session-projection-reducer";
import { routingScenarios, RoutingWorld, type RoutingClient } from "@src/host/__tests__/routing-world";
import { DockLayoutSchema } from "@src/host/dock-layout-policy";
import type { SessionConnection, SessionEndpoint } from "@src/host/session-endpoint";
import type { PickyAgentSession } from "@src/protocol";
import { PROTOCOL_VERSION } from "@src/protocol-base";
import type { HostFrame } from "../host/host-client";
import { silentLog } from "../log";
import { fakeSession } from "../testing/fake-host";
import { Dock, dockEntries } from "./dock";
import { Sessions, type SessionsHandlers } from "./sessions";

const contracts = new URL("../../../../contracts/", import.meta.url);

function fixtures(directory: string): Array<{ name: string; value: Record<string, unknown> }> {
  const base = new URL(`${directory}/`, contracts);
  return readdirSync(base).filter((name) => name.endsWith(".json")).sort().map((name) => ({ name, value: JSON.parse(readFileSync(new URL(name, base), "utf8")) as Record<string, unknown> }));
}

function sessionsWith(handlers: Partial<SessionsHandlers> = {}): Sessions {
  const nothing = (): void => {};
  return new Sessions({ requestSnapshot: nothing, onChanged: nothing, onRemoved: nothing, onListed: nothing, onStalled: nothing, ...handlers }, silentLog);
}

/** Only the keys the fixture lists; `null` in it means "no value". */
function expectPartial(actual: unknown, expected: unknown, path: string): void {
  if (expected === null) return expect(actual ?? null, path).toBeNull();
  if (Array.isArray(expected)) {
    expect(actual, path).toHaveLength(expected.length);
    return expected.forEach((item, index) => expectPartial((actual as unknown[])[index], item, `${path}[${index}]`));
  }
  if (typeof expected !== "object") return expect(actual, path).toBe(expected);
  for (const [key, value] of Object.entries(expected)) expectPartial((actual as Record<string, unknown> | undefined)?.[key], value, `${path}.${key}`);
}

describe("contracts/projection/conformance", () => {
  // parity: P22-035, P22-036, P22-037, P22-039, P22-040, P23-011, P23-013
  it.each(fixtures("projection/conformance"))("$name", ({ value }) => {
    const sessions = sessionsWith();
    const scenario = value as { events: HostFrame[]; expect: { sessionPresent?: boolean; sections?: Record<string, unknown>; queueModes?: Record<string, unknown> } };
    // A recovery snapshot counts only for the request it answers, and these scenarios made none: they come as bootstrap ones.
    for (const { requestId: _requestId, ...event } of scenario.events) sessions.receive(event as HostFrame);
    const session = sessions.get("session-conformance");
    if (scenario.expect.sessionPresent === false) return expect(session).toBeUndefined();
    expect(session).toBeDefined();
    expectPartial(session!.state.sections, scenario.expect.sections ?? {}, "sections");
    expectPartial(session!.state.queueModes, scenario.expect.queueModes ?? {}, "queueModes");
  });
});

/** client-core's sessions as a client of the Host's real session endpoint. */
class CoreRoutingClient implements RoutingClient {
  up = false;
  private connection?: SessionConnection;
  private registrations = 0;
  private readonly sessions = sessionsWith({
    requestSnapshot: (sessionId, requestId) => this.command({ id: requestId, type: "getSessionProjectionSnapshot", requestId, sessionId }),
  });

  constructor(private readonly endpoint: () => SessionEndpoint) {}

  connect(): void {
    this.up = true;
    this.connection = this.endpoint().connect(this);
    const id = `registration-${(this.registrations += 1)}`;
    this.sessions.registering(id);
    this.command({ id, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "desktop" });
  }

  disconnect(): void {
    this.up = false;
    this.sessions.disconnected();
    this.connection?.closed();
    this.connection = undefined;
  }

  command(frame: Record<string, unknown>): void {
    this.connection?.receive(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...frame }));
  }

  send(text: string): void {
    this.sessions.receive(JSON.parse(text) as HostFrame);
  }

  close(code: number): void {
    this.disconnect();
    if (code === 4000) queueMicrotask(() => this.connect());
  }

  bufferedAmount(): number {
    return 0;
  }

  sessionIds(): string[] {
    return [...this.sessions.entries().keys()];
  }

  title(sessionId: string): string | undefined {
    const session = this.sessions.get(sessionId);
    return session && materializeSessionProjection(session.state)?.title;
  }
}

describe("contracts/session-routing", () => {
  // parity: P22-045, P22-046, P22-047, P23-017
  it.each(routingScenarios.map((scenario) => ({ name: scenario.name, scenario })))("$name", async ({ scenario }) => {
    await new RoutingWorld(scenario, (endpoint) => new CoreRoutingClient(endpoint)).run();
  });
});

describe("contracts/dock-order", () => {
  // parity: P22-001
  it.each(fixtures("dock-order"))("$name", ({ value }) => {
    const { activeSessionIds, cycleSessionIds } = value as { activeSessionIds: string[]; cycleSessionIds: string[] };
    const entries = dockEntries(DockLayoutSchema.parse(value.layout), activeSessionIds);
    expect(entries.flatMap((entry) => (entry.kind === "session" ? [entry.id] : entry.group.memberIds))).toEqual(cycleSessionIds);
  });
});

function sessionsHolding(...projections: Array<Partial<PickyAgentSession> & { id: string }>): Sessions {
  const sessions = sessionsWith();
  for (const projection of projections) {
    sessions.receive({ type: "sessionProjectionSnapshot", sessionId: projection.id, epoch: "e", revision: 1, complete: true, omittedFields: [], projection: fakeSession(projection) });
  }
  return sessions;
}

describe("the dock from the Host's frames", () => {
  // parity: P22-001, P22-029
  it("draws the layout and folder snapshots of contracts/", () => {
    const dock = new Dock(sessionsHolding({ id: "session-1" }, { id: "session-2" }, { id: "session-3", archived: true }, { id: "session-4" }), { isUnread: () => false });
    dock.setLive(true);
    const layout = fixtures("dock-layout-protocol").find(({ name }) => name === "dock-layout-snapshot.event.json")!.value;
    const folders = fixtures("pickle-folders-protocol").find(({ name }) => name === "pickle-folders-snapshot.event.json")!.value;
    expect(dock.receive(layout as HostFrame)).toBe(true);
    expect(dock.receive(folders as HostFrame)).toBe(true);
    const state = dock.state();
    expect(state.entries).toEqual([
      { kind: "session", id: "session-1" },
      { kind: "group", group: { id: "7B1D2C3E-0000-4000-8000-000000000001", name: "Release work", colorRaw: 2, isCollapsed: true, memberIds: ["session-2"] } },
      { kind: "session", id: "session-4" },
    ]);
    expect(Object.keys(state.rows).sort()).toEqual(["session-1", "session-2", "session-4"]);
    expect(state.folders).toEqual({ pinned: ["/Users/example/work/picky"], recent: ["/Users/example/scratch", "/tmp/demo"], frequent: ["/Users/example/work/site", "/Users/example/scratch"] });
  });

  // parity: P22-055, P22-058, P21-157
  it("summarizes a Pickle's question, plan, background work, and next timed message", () => {
    const at = "2026-12-24T10:00:00.000Z";
    const dock = new Dock(sessionsHolding({
      id: "a",
      status: "waiting_for_input",
      pendingExtensionUiRequest: { id: "q", sessionId: "a", method: "confirm", createdAt: at },
      todoState: { updatedAt: at, tasks: [{ id: "1", content: "x", status: "completed" }, { id: "2", content: "y", status: "pending" }] },
      asyncWorkSummary: { tracking: "ready", activeRootCount: 0, pendingCompletionCount: 1, uncertainExecutionCount: 0, attentionCount: 2, workRevision: 1, canReleaseRuntime: false },
      scheduledMessages: [{ id: "late", text: "", createdAt: at, dueAt: "2026-12-26T00:00:00+09:00" }, { id: "soon", text: "", createdAt: at, dueAt: "2026-12-25T12:00:00.000Z" }],
    }, {
      id: "b",
      pendingExtensionUiRequest: { id: "n", sessionId: "b", method: "notify", createdAt: at },
    }), { isUnread: () => false });
    expect(dock.state().rows.a).toMatchObject({ pendingQuestion: true, todo: { done: 1, total: 2 }, backgroundWork: true, backgroundAttention: 2, nextScheduledAt: "2026-12-25T12:00:00.000Z" });
    expect(dock.state().rows.b).toMatchObject({ pendingQuestion: false, backgroundWork: false });
  });

  // parity: P22-082
  it("lists the archive most recently archived first, in pages, and says when it changed", () => {
    const sessions = sessionsHolding(
      { id: "no-time-old", archived: true, createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "no-time-new", archived: true, createdAt: "2026-02-01T00:00:00.000Z" },
      { id: "first", archived: true, archivedAt: "2026-12-01T00:00:00.000Z" },
      { id: "last", archived: true, archivedAt: "2026-12-02T00:00:00.000Z" },
    );
    const dock = new Dock(sessions, { isUnread: () => false });
    const { count, version } = dock.state().archived;
    expect(count).toBe(4);
    const page = dock.archivedPage(undefined, 3)!;
    expect(page.rows.map(({ id }) => id)).toEqual(["last", "first", "no-time-new"]);
    expect(dock.archivedPage(page.next!, 3)).toMatchObject({ rows: [{ id: "no-time-old" }], next: null });
    expect(dock.archivedPage("gone", 3)).toBeUndefined();
    expect(dock.state().archived.version).toBe(version);
    sessions.remove(["first"]);
    expect(dock.state().archived).toEqual({ count: 3, version: version + 1 });
  });
});
