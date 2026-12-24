import { describe, expect, it, vi } from "vitest";
import type { PickySessionMessage } from "@src/protocol";
import type { CommandName, CommandOutcome, Cut, SessionState } from "../../../client-core/src/page/protocol";
import { RecordedSource } from "../page/source";
import { sessionView } from "../testing/recordings";
import { sessionFeed } from "./session-feed";

type Message = Cut<PickySessionMessage>;
const message = (id: string, more: Partial<Message> = {}): Message => ({ id, kind: "agent_text", createdAt: "2026-01-01T00:00:00Z", text: id, ...more });
const state = (items: Message[], older = 0): SessionState => ({ availability: "ready", session: sessionView("s", { messages: { items, older } }) });
const refused: CommandOutcome = { ok: false, error: { code: "notFound", message: "", uncertain: false } };

function feedOn(first: SessionState, answer: (name: CommandName, args: never) => CommandOutcome | Promise<CommandOutcome>) {
  const source = new RecordedSource({ "session/s": first });
  source.answer = answer as typeof source.answer;
  const feed = sessionFeed(source, "s");
  const texts = () => { const now = feed.state.value; return now?.availability === "ready" ? now.session.messages?.items.map(({ text }) => text) : undefined; };
  return { source, feed, texts };
}

describe("long items", () => {
  // parity: P01-011, P03-089
  it("are read in full, and read again when the version that was cut changes, without falling back to the cut text", async () => {
    let text = "whole one";
    const { source, texts } = feedOn(state([message("a", { text: "whole…", cut: true, fullHash: "h1" })]), () => ({ ok: true, value: { item: message("a", { text }), editToken: "t" } }));
    expect(texts()).toEqual(["whole…"]);
    await vi.waitFor(() => expect(texts()).toEqual(["whole one"]));
    text = "whole two";
    source.set("session/s", state([message("a", { text: "whole…", cut: true, fullHash: "h2" })]));
    expect(texts()).toEqual(["whole one"]);
    await vi.waitFor(() => expect(texts()).toEqual(["whole two"]));
    expect(source.sent.map(({ args }) => (args as { fullHash: string }).fullHash)).toEqual(["h1", "h2"]);
  });

  it("that keep growing are read one at a time, and the last version is read", async () => {
    const answers: Array<(outcome: CommandOutcome) => void> = [];
    const cut = (hash: string) => state([message("a", { text: "…", cut: true, fullHash: hash })]);
    const { source, texts } = feedOn(cut("h1"), () => new Promise((resolve) => answers.push(resolve)));
    for (const hash of ["h2", "h3"]) source.set("session/s", cut(hash));
    expect(source.sent).toHaveLength(1);
    // The version that was asked for is gone by now.
    answers[0]!(refused);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!({ ok: true, value: { item: message("a", { text: "all" }), editToken: "t" } });
    await vi.waitFor(() => expect(texts()).toEqual(["all"]));
    expect(source.sent.map(({ args }) => (args as { fullHash: string }).fullHash)).toEqual(["h1", "h3"]);
  });

  it("in the queue give the proof their edit needs", async () => {
    const view = sessionView("s");
    const queued = { id: "q", text: "long…", enqueuedAt: "2026-01-01T00:00:00Z", cut: true, fullHash: "h" } as never;
    const { feed } = feedOn({ availability: "ready", session: { ...view, queue: { ...view.queue!, followUps: { items: [queued], older: 0 } } } }, () => ({ ok: true, value: { item: { id: "q", text: "long text" } as never, editToken: "proof" } }));
    expect(feed.editToken("q")).toBeUndefined();
    await vi.waitFor(() => expect(feed.editToken("q")).toBe("proof"));
    const now = feed.state.value;
    expect(now?.availability === "ready" && now.session.queue?.followUps.items[0]?.text).toBe("long text");
  });
});

describe("earlier messages", () => {
  it("join on before the first one, one page at a time, and stay when newer ones push the topic's window on", async () => {
    const { source, feed, texts } = feedOn(state([message("c"), message("d")], 2), (_name, { before }: { before: string }) => ({ ok: true, value: before === "c" ? { messages: [message("b")], older: 1 } : { messages: [message("a")], older: 0 } }));
    expect(feed.older.value).toBe(true);
    await Promise.all([feed.loadOlder(), feed.loadOlder()]);
    expect(texts()).toEqual(["b", "c", "d"]);
    source.set("session/s", state([message("d"), message("e")], 3));
    expect(texts()).toEqual(["b", "c", "d", "e"]);
    await feed.loadOlder();
    expect([texts(), feed.older.value]).toEqual([["a", "b", "c", "d", "e"], false]);
    expect(source.sent).toHaveLength(2);
  });

  it("go when a rewind leaves a conversation that fits", async () => {
    const { source, feed, texts } = feedOn(state([message("b")], 1), () => ({ ok: true, value: { messages: [message("a")], older: 0 } }));
    await feed.loadOlder();
    source.set("session/s", state([message("a")]));
    expect(texts()).toEqual(["a"]);
  });
});
