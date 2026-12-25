import { afterEach, describe, expect, it, vi } from "vitest";
import { Sessions } from "../fold/sessions";
import { sessionList, sessionView } from "../fold/session-view";
import { silentLog } from "../log";
import { PageClient } from "../page/client";
import { applyPatch } from "../page/patch";
import type { CommandOutcome, CoreToPage, SessionView, Topic } from "../page/protocol";
import { fakeSession } from "../testing/fake-host";
import { jsonBytes, MAX_PAGE_MESSAGE_BYTES } from "./budget";
import { diffStates } from "./diff";
import { PageConnection } from "./page-connection";
import { TopicHub } from "./topic-hub";

afterEach(() => void vi.useRealTimers());

/** What a page has after the patch crossed the wire. */
const patched = (before: unknown, after: unknown) => applyPatch(before, JSON.parse(JSON.stringify(diffStates(before, after))) as ReturnType<typeof diffStates>);

describe("patches", () => {
  it.each<[string, unknown, unknown]>([
    ["fields added, changed, removed, and nulled", { a: 1, b: { c: 2, d: 3 }, e: [1] }, { a: null, b: { c: 2 }, f: "x" }],
    ["undefined as absent", { a: 1, b: undefined }, { a: undefined, b: 2 }],
    ["items inserted, removed, and replaced", { list: [1, 2, 3, 4] }, { list: [1, 9, 8, 4, 5] }],
    ["an item changed inside", [{ id: 1, text: "a" }, { id: 2, text: "b" }], [{ id: 1, text: "a" }, { id: 2, text: "bc" }]],
    ["a list that became empty", { list: [1, 2] }, { list: [] }],
    ["a value of another shape", { a: [1] }, { a: { 0: 1 } }],
    ["a key that names a prototype", {}, JSON.parse('{"__proto__":{"x":1}}')],
    ["the whole state", null, { a: 1 }],
  ])("rebuild the next state: %s", (_name, before, after) => {
    expect(patched(before, after)).toEqual(JSON.parse(JSON.stringify(after)));
  });

  // parity: P22-038
  it("send only the new words of a streaming message and leave the others' identity alone", () => {
    const first = { id: "1", text: "done" };
    const before = { items: [first, { id: "2", text: "Hel" }] };
    const after = { items: [first, { id: "2", text: "Hello" }] };
    expect(diffStates(before, after)).toEqual([{ op: "append", path: ["items", 1, "text"], text: "lo" }]);
    expect((patched(before, after) as typeof after).items[0]).toBe(first);
  });

  it("move a window of newest items without sending the kept ones again", () => {
    const items = Array.from({ length: 50 }, (_, id) => ({ id }));
    expect(diffStates(items.slice(0, 40), items.slice(2, 41))).toEqual([
      { op: "splice", path: [], index: 0, remove: 2, insert: [] },
      { op: "splice", path: [], index: 38, remove: 0, insert: [{ id: 40 }] },
    ]);
  });
});

function pageOn(read: (topic: Topic) => unknown, run: () => Promise<CommandOutcome> = async () => ({ ok: true, value: null })) {
  const hub = new TopicHub(read);
  const client = new PageClient();
  const messages: CoreToPage[] = [];
  const sizes: number[] = [];
  const transport = { buffered: 0, drop: false };
  const connection = new PageConnection(hub, run, {
    send: (text) => {
      sizes.push(Buffer.byteLength(text));
      messages.push(JSON.parse(text) as CoreToPage);
      if (!transport.drop) client.receive(text);
    },
    bufferedBytes: () => transport.buffered,
  });
  const sent: string[] = [];
  client.opened((text) => {
    sent.push(text);
    connection.receive(text);
  });
  return { hub, client, connection, messages, sizes, transport, sent };
}

describe("a page's topics", () => {
  // parity: P20-206
  it("start with a snapshot, follow with patches on its revision, and stop when nobody listens", () => {
    let count = 1;
    const { hub, client, messages } = pageOn(() => ({ count }));
    const seen: unknown[] = [];
    const stop = client.subscribe("dock", (state) => void seen.push(state));
    count = 2;
    hub.touch("dock");
    hub.flush();
    hub.touch("dock");
    hub.flush();
    expect(seen).toEqual([{ count: 1 }, { count: 2 }]);
    expect(messages.map(({ type }) => type)).toEqual(["snapshot", "patch"]);
    const [snapshot, patch] = messages as [Extract<CoreToPage, { type: "snapshot" }>, Extract<CoreToPage, { type: "patch" }>];
    expect(patch.baseRevision).toBe(snapshot.revision);
    expect(patch.revision).toBeGreaterThan(patch.baseRevision);
    stop();
    count = 3;
    hub.touch("dock");
    hub.flush();
    expect(messages).toHaveLength(2);
  });

  // parity: P21-104
  it("get many changes of one moment as one, each page the same", () => {
    vi.useFakeTimers();
    let count = 0;
    const { hub, client, messages } = pageOn(() => ({ count }));
    // The dock of a second display, on the same hub.
    const other = { client: new PageClient(), types: [] as string[], seen: [] as unknown[] };
    const connection = new PageConnection(hub, async () => ({ ok: true, value: null }), { send: (text) => { other.types.push((JSON.parse(text) as CoreToPage).type); other.client.receive(text); }, bufferedBytes: () => 0 });
    other.client.opened((text) => connection.receive(text));
    const seen: unknown[] = [];
    client.subscribe("dock", (state) => void seen.push(state));
    other.client.subscribe("dock", (state) => void other.seen.push(state));
    for (count = 1; count < 20; count += 1) hub.touch("dock");
    expect(messages).toHaveLength(1);
    vi.advanceTimersByTime(20);
    expect([messages.map(({ type }) => type), other.types]).toEqual([["snapshot", "patch"], ["snapshot", "patch"]]);
    expect([seen, other.seen]).toEqual([[{ count: 0 }, { count: 20 }], [{ count: 0 }, { count: 20 }]]);
  });

  it("get a new snapshot after a patch was lost, instead of a wrong state", () => {
    let count = 1;
    const { hub, client, transport, sent } = pageOn(() => ({ count, list: [count] }));
    client.subscribe("dock", () => {});
    transport.drop = true;
    count = 2;
    hub.touch("dock");
    hub.flush();
    transport.drop = false;
    expect(client.state("dock")).toMatchObject({ count: 1 });
    count = 3;
    hub.touch("dock");
    hub.flush();
    expect(client.state("dock")).toEqual({ count: 3, list: [3] });
    expect(sent.filter((text) => text.includes('"subscribe"'))).toHaveLength(2);
  });

  it("send a slow page one newest snapshot when it has caught up, not every step", () => {
    vi.useFakeTimers();
    let count = 1;
    const { hub, client, messages, transport } = pageOn(() => ({ count }));
    client.subscribe("dock", () => {});
    transport.buffered = 100 * MAX_PAGE_MESSAGE_BYTES;
    for (count = 2; count < 50; count += 1) {
      hub.touch("dock");
      hub.flush();
    }
    vi.advanceTimersByTime(500);
    expect(messages).toHaveLength(1);
    transport.buffered = 0;
    hub.touch("dock");
    hub.flush();
    expect(messages).toHaveLength(1);
    vi.advanceTimersByTime(500);
    expect(messages.map(({ type }) => type)).toEqual(["snapshot", "snapshot"]);
    expect(client.state("dock")).toEqual({ count: 50 });
  });

  it("answer a page that asks again with one snapshot, not with the change it missed as well", () => {
    let count = 1;
    const { hub, client, connection, messages } = pageOn(() => ({ count }));
    client.subscribe("dock", () => {});
    count = 2;
    hub.touch("dock");
    connection.receive(JSON.stringify({ type: "subscribe", topic: "dock" }));
    expect(messages.map(({ type }) => type)).toEqual(["snapshot", "snapshot"]);
    expect(client.state("dock")).toEqual({ count: 2 });
  });

  // parity: P21-104
  it("show what a command changed before its result", async () => {
    let count = 1;
    const box: { hub?: TopicHub } = {};
    const { hub, client, messages } = pageOn(() => ({ count }), async () => {
      count = 2;
      box.hub!.touch("dock");
      return { ok: true, value: null };
    });
    box.hub = hub;
    client.subscribe("dock", () => {});
    await client.command("session.abort", { sessionId: "a" });
    expect(messages.map(({ type }) => type)).toEqual(["snapshot", "patch", "result"]);
  });

  it("answer an unreadable message and an unknown topic without ending the connection", () => {
    const { connection, client, messages } = pageOn(() => ({}));
    for (const text of ["{", '{"type":"subscribe","topic":"secrets"}', '{"type":"subscribe","topic":"session/a b"}', '{"type":"boo"}']) connection.receive(text);
    expect(messages.map(({ type }) => type)).toEqual(["invalid", "invalid", "invalid", "invalid"]);
    client.subscribe("dock", () => {});
    expect(client.state("dock")).toEqual({});
  });

  it("report a command as uncertain when the page's own connection is lost, and ask for every topic again", async () => {
    const { client } = pageOn(() => ({ count: 1 }), () => new Promise(() => {}));
    client.subscribe("dock", () => {});
    const waiting = client.command("session.abort", { sessionId: "a" });
    client.closed();
    expect(await waiting).toMatchObject({ ok: false, error: { code: "noAnswer", uncertain: true } });
    expect(client.state("dock")).toEqual({ count: 1 });
    const again: string[] = [];
    client.opened((text) => void again.push(text));
    expect(again.map((text) => JSON.parse(text) as unknown)).toEqual([{ type: "subscribe", topic: "dock" }]);
  });
});

describe("the message budget", () => {
  /** About the size and shape of the largest real session seen: 6.7 MB, most of it tool calls. */
  function largeSession(): Sessions {
    const nothing = (): void => {};
    const sessions = new Sessions({ requestSnapshot: nothing, onChanged: nothing, onRemoved: nothing, onListed: nothing, onStalled: nothing }, silentLog);
    const at = "2026-12-01T00:00:00.000Z";
    const projection = fakeSession({
      id: "large",
      tools: Array.from({ length: 1_300 }, (_, index) => ({ toolCallId: `t${index}`, name: "bash", status: "succeeded", argsPreview: "a".repeat(1_000), resultPreview: "ㄱ".repeat(1_000) })),
      messages: Array.from({ length: 1_500 }, (_, index) => ({ id: `m${index}`, kind: "agent_text", createdAt: at, text: `${index} ${"한글 text ".repeat(index === 1_499 ? 20_000 : 60)}` })),
      changedFiles: Array.from({ length: 3_000 }, (_, index) => ({ path: `/work/file-${index}.ts`, status: "modified" })),
      queuedFollowUps: [{ id: "q", text: "x".repeat(300_000), enqueuedAt: at }],
      lastRequest: { source: "followUp", text: "y".repeat(400_000) },
      finalAnswer: "z".repeat(400_000),
    });
    expect(jsonBytes(projection)).toBeGreaterThan(6_500_000);
    sessions.receive({ type: "sessionProjectionSnapshot", sessionId: "large", epoch: "e", revision: 1, complete: true, omittedFields: [], projection });
    return sessions;
  }
  const view = (sessions: Sessions) => ({ availability: "ready", session: sessionView(sessions.get("large")!, false, sessions.presence("large"), null)! });

  it("holds for a 6.7 MB session: one message, the newest items, long text cut", () => {
    const sessions = largeSession();
    const { client, messages, sizes } = pageOn(() => view(sessions));
    client.subscribe("session/large", () => {});
    expect(messages.map(({ type }) => type)).toEqual(["snapshot"]);
    expect(sizes[0]).toBeLessThan(MAX_PAGE_MESSAGE_BYTES);
    const { session } = client.state("session/large") as { session: SessionView };
    const shown = session.messages!;
    expect(shown.items.at(-1)).toMatchObject({ id: "m1499", cut: true });
    expect(shown.items.length).toBeGreaterThan(50);
    expect(shown.older + shown.items.length).toBe(1_500);
    expect(shown.items[0]!.id).toBe(`m${shown.older}`);
    expect(session.tools!.items.at(-1)?.toolCallId).toBe("t1299");
    expect(session.queue!.followUps.items[0]).toMatchObject({ id: "q", cut: true });
  });

  it("costs one new message, not the conversation, when the large session goes on", () => {
    const sessions = largeSession();
    const { hub, client, sizes } = pageOn(() => view(sessions));
    client.subscribe("session/large", () => {});
    sessions.receive({
      type: "sessionProjectionTransaction", sessionId: "large", epoch: "e", baseRevision: 1, revision: 2,
      mutations: [{ type: "messageAppend", message: { id: "new", kind: "agent_text", createdAt: "2026-12-01T00:00:01.000Z", text: "short" } }],
    });
    hub.touch("session/large");
    hub.flush();
    expect((client.state("session/large") as { session: SessionView }).session.messages!.items.at(-1)?.text).toBe("short");
    expect(sizes[1]).toBeLessThan(2_000);
  });

  it("tells the page when only the hidden end of a cut message changed", () => {
    const sessions = largeSession();
    const { hub, client } = pageOn(() => view(sessions));
    client.subscribe("session/large", () => {});
    const last = () => (client.state("session/large") as { session: SessionView }).session.messages!.items.at(-1)!;
    const before = last();
    const whole = sessionList(sessions.get("large")!, "messages")!.at(-1)!;
    sessions.receive({
      type: "sessionProjectionTransaction", sessionId: "large", epoch: "e", baseRevision: 1, revision: 2,
      mutations: [{ type: "messageReplace", messageId: whole.id, message: { ...whole, text: `${whole.text!.slice(0, -1)}!` } }],
    });
    hub.touch("session/large");
    hub.flush();
    expect(last().text).toBe(before.text);
    expect(last().fullHash).not.toBe(before.fullHash);
  });

  it("cuts anything larger into parts that each stay under it and join to the same message", async () => {
    const value = `${"\u0000\"\\😀한".repeat(300_000)}`;
    const { client, sizes, messages } = pageOn(() => ({ value }), async () => ({ ok: true, value: value as never }));
    client.subscribe("dock", () => {});
    expect(client.state("dock")).toEqual({ value });
    expect(await client.command("session.abort", { sessionId: "a" })).toEqual({ ok: true, value });
    expect(new Set(messages.map(({ type }) => type))).toEqual(new Set(["part"]));
    expect(Math.max(...sizes)).toBeLessThanOrEqual(MAX_PAGE_MESSAGE_BYTES);
    // Twice several megabytes: 0.5 s on a Mac, over 5 s once on a busy Windows VM.
  }, 30_000);

  const large = (letter: string) => ({ ok: true, value: letter.repeat(3 * MAX_PAGE_MESSAGE_BYTES) as never }) as const;

  it("lets topics and other results pass between the parts of a large one", async () => {
    let count = 1;
    const outcomes = [large("a"), large("b"), { ok: true, value: null } as const];
    const { hub, client, messages, transport } = pageOn(() => ({ count }), async () => outcomes.shift()!);
    client.subscribe("dock", () => {});
    const done: string[] = [];
    const ask = (name: string) => client.command("session.abort", { sessionId: "a" }).then((outcome) => { done.push(name); return outcome; });
    transport.buffered = 2 * MAX_PAGE_MESSAGE_BYTES;
    const [first, second] = [ask("first"), ask("second")];
    await vi.waitFor(() => expect(messages.filter(({ type }) => type === "part")).toHaveLength(2));
    const small = ask("small");
    count = 2;
    hub.touch("dock");
    await small;
    expect(client.state("dock")).toEqual({ count: 2 });
    expect(done).toEqual(["small"]);
    const waiting = messages.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(messages.length, "nothing more leaves for a page that does not keep up").toBe(waiting);
    transport.buffered = 0;
    expect(await Promise.all([first, second])).toEqual([large("a"), large("b")]);
  });

  // parity: P22-158, P06-018
  it("stops a large result half way when the page cancels it", async () => {
    const { client, messages, transport } = pageOn(() => ({}), async () => large("a"));
    transport.buffered = 2 * MAX_PAGE_MESSAGE_BYTES;
    const controller = new AbortController();
    const waiting = client.command("repository.query", { cwd: "/work", query: { kind: "diff" } }, controller.signal);
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    controller.abort();
    expect(await waiting).toMatchObject({ ok: false, error: { code: "cancelled", uncertain: false } });
    expect(messages.map(({ type }) => type)).toEqual(["part", "part", "result"]);
  });
});
