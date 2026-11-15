import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryFileStore, memoryEntryId } from "../features/memory/memory-store.js";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createPickyMemoryExtension } from "./picky-memory-extension.js";

type Tool = { name: string; execute: (id: string, params: unknown, signal: undefined, onUpdate: undefined, ctx: unknown) => Promise<{ content: Array<{ text: string }> }> };
type TurnResult = { systemPrompt?: string; message?: { customType: string; content: string; display: boolean; details: unknown } } | undefined;

const BASE = "BASE";
const FOOTER = [
  "memory_recall returns profile memories before log and note, while keeping only query matches.",
  "Use memory_recall({ query }) to search, then memory_recall({ id }) for full content. Filters accept scope and tier.",
  "When storing, reuse a listed topic where possible. New memories default to tier 'profile'.",
];
/** The system prompt of a session whose frozen index lists these titles. */
const promptListing = (...lines: string[]) => [BASE, "", "[Memory Layer]", "# Memory Index", ...lines, ...FOOTER].join("\n");

/** The slice of Pi's extension API the memory extension uses, over a real Pi session (in memory). */
function fakeSession(manager: SessionManager) {
  const tools = new Map<string, Tool>();
  const handlers = new Map<string, (event: unknown, ctx: unknown) => Promise<TurnResult>>();
  const ctx = { cwd: "/work/y", sessionManager: manager };
  const pi = {
    registerTool: (tool: Tool) => { tools.set(tool.name, tool); },
    on: (event: string, handler: never) => { handlers.set(event, handler); },
    appendEntry: (customType: string, data: unknown) => { manager.appendCustomEntry(customType, data); },
  };
  return {
    pi,
    manager,
    toolNames: () => [...tools.keys()],
    call: async (name: string, params: unknown) => (await tools.get(name)!.execute("call", params, undefined, undefined, ctx)).content[0]!.text,
    startTurn: (systemPrompt: string) => handlers.get("before_agent_start")!({ type: "before_agent_start", systemPrompt }, ctx),
    /**
     * One turn as Pi runs it: the handlers, then the user's message, then the message a handler asked for, then
     * the answer. Returns what the request carries: the system prompt and the memory update told in this turn.
     */
    turn: async (text = "next") => {
      const result = await handlers.get("before_agent_start")!({ type: "before_agent_start", systemPrompt: BASE }, ctx);
      const userId = manager.appendMessage({ role: "user", content: text, timestamp: Date.now() });
      const updateId = result?.message
        ? manager.appendCustomMessageEntry(result.message.customType, result.message.content, result.message.display, result.message.details)
        : undefined;
      const answerId = manager.appendMessage({
        role: "assistant", content: [{ type: "text", text: "ok" }], api: "test", provider: "test", model: "test", stopReason: "stop", timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      } as never);
      return { systemPrompt: result?.systemPrompt ?? BASE, update: result?.message?.content, hidden: result?.message?.display === false, userId, updateId, answerId };
    },
  };
}

/** What the session file holds for the extension: the custom entries, as `[customType, data]`. */
const customEntries = (manager: SessionManager) => manager.getEntries().flatMap((entry) => (entry.type === "custom" ? [[entry.customType, entry.data]] : []));

let root: string;
let store: MemoryFileStore;

function load(manager: SessionManager, access: Partial<Parameters<typeof createPickyMemoryExtension>[0]> = {}) {
  const session = fakeSession(manager);
  const extension = createPickyMemoryExtension({ store, projectIdOf: async () => "github-com-x-y", ...access }, "picky-session");
  if (typeof extension === "function") throw new Error("expected a named inline extension");
  void extension.factory(session.pi as never);
  return session;
}

const newSession = (id = "pi-1") => SessionManager.inMemory("/work/y", { id });
/** A session started from a copy of another one's file, under an id of its own (a handoff, a fork). */
function forkOf(parent: SessionManager, id: string): SessionManager {
  const header = { ...parent.getHeader()!, id };
  return SessionManager.inMemory("/work/y", undefined, [header, ...parent.getEntries()]);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "picky-memory-extension-"));
  store = new MemoryFileStore({ baseDir: () => root });
});

afterEach(async () => {
  // A turn's index is recorded in the background; let that write finish before the folder goes.
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

describe("Picky's own memory tools", () => {
  it("offers the four memory tools and ends the system prompt with the memory index", async () => {
    const session = load(newSession());
    expect(session.toolNames()).toEqual(["memory_remember", "memory_recall", "memory_forget", "memory_list"]);
    // With no memory there is no block, and the prompt is left as it came.
    expect(await load(newSession("pi-0")).startTurn(BASE)).toBeUndefined();

    expect(await session.call("memory_remember", { content: "답은 한국어로 해요.", title: "응답 언어", scope: "user" })).toContain("Title: 응답 언어");
    const turn = await session.startTurn(BASE);
    expect(turn?.systemPrompt).toBe(promptListing("- [user/profile] general/응답 언어"));
    expect(turn?.message).toBeUndefined();
    await expect(session.call("memory_recall", { id: "000000000000" })).rejects.toThrow("Recall failed: Memory not found with id and supplied filters: 000000000000");
  });

  it("reads session memories the Memory Layer extension saved, and hides them from a fork", async () => {
    // Entries as `@ryan_nookpi/pi-extension-memory-layer` 0.7.0 appends them.
    const manager = newSession();
    manager.appendCustomEntry("memory-layer-agent", { schemaVersion: 1, ownerSessionId: "pi-1", topic: "general", title: "말투", content: "이 대화에서는 존댓말로.", tier: "profile" });
    manager.appendCustomEntry("memory-layer-agent", { schemaVersion: 1, ownerSessionId: "pi-1", topic: "general", title: "지운 것", content: "x", tier: "note" });
    manager.appendCustomEntry("memory-layer-agent-delete", { schemaVersion: 1, ownerSessionId: "pi-1", id: memoryEntryId("agent", "pi-1", "general", "지운 것", "x") });
    const session = load(manager);
    expect(await session.call("memory_list", { scope: "agent" })).toBe("### profile\n\n[agent Memory]\n## general.md\n- 말투");

    await session.call("memory_remember", { content: "새 약속", title: "약속", scope: "agent", tier: "log" });
    expect(customEntries(manager).at(-1)).toEqual(["memory-layer-agent", { schemaVersion: 1, ownerSessionId: "pi-1", topic: "general", title: "약속", content: "새 약속", tier: "log" }]);

    const fork = load(forkOf(manager, "pi-2"));
    expect(await fork.call("memory_list", { scope: "agent" })).toBe("No active memories.");
    expect((await store.list()).entries).toEqual([]);
  });
});

// The cases the model in tools/memory-index/tla checks, on a real Pi session. Each scenario names the mode that
// fails it there.
describe("the memory index a session is given", () => {
  const save = (title: string) => store.remember({ scope: "user", projectId: null, topic: "general", title, content: `${title} 본문`, tier: "profile" });
  const remove = async (title: string) => store.delete((await store.list()).entries.find((entry) => entry.title === title)!.memoryId);
  const line = (title: string) => `- [user/profile] general/${title}`;
  const update = (counts: string, ...rest: string[]) => [`[Memory Layer] Memory index changed since this session last saw it (${counts}). For reference only; not a request.`, ...rest].join("\n");

  it("keeps the system prompt the same bytes when memories change, and tells each change once in a hidden message (old)", async () => {
    await save("응답 언어");
    const session = load(newSession());
    const first = await session.turn();
    expect(first).toMatchObject({ systemPrompt: promptListing(line("응답 언어")), update: undefined });

    // Another Pickle saves a memory, and memory cleanup removes one.
    await save("배포 요일");
    const second = await session.turn();
    expect(second.systemPrompt).toBe(first.systemPrompt);
    expect(second).toMatchObject({ update: update("1 added", "Added:", line("배포 요일")), hidden: true });
    expect(await session.turn()).toMatchObject({ systemPrompt: first.systemPrompt, update: undefined });

    await remove("응답 언어");
    await save("커밋 규칙");
    expect(await session.turn()).toMatchObject({
      systemPrompt: first.systemPrompt,
      update: update("1 added, 1 removed", "Added:", line("커밋 규칙"), "Removed:", line("응답 언어")),
    });
    expect(await session.turn()).toMatchObject({ systemPrompt: first.systemPrompt, update: undefined });
  });

  it("gives a resumed session the list it had, not the list of the moment (memory)", async () => {
    await save("응답 언어");
    const manager = newSession();
    const first = await load(manager).turn();
    await save("배포 요일");
    await load(manager).turn();

    // The daemon stopped and the file was opened again: a sleeping Pickle woke, or Picky restarted.
    const resumed = load(SessionManager.inMemory("/work/y", undefined, [manager.getHeader()!, ...manager.getEntries()]));
    expect(await resumed.turn()).toMatchObject({ systemPrompt: first.systemPrompt, update: undefined });
  });

  it("takes back an update a compaction kept when the memory is gone again (proposed)", async () => {
    await save("응답 언어");
    const session = load(newSession());
    const first = await session.turn();
    await save("임시 규칙");
    const told = await session.turn();
    expect(told.update).toBe(update("1 added", "Added:", line("임시 규칙")));

    // The memory is removed, and the compaction keeps the message that announced it.
    await remove("임시 규칙");
    session.manager.appendCompaction("요약", told.updateId!, 1000);
    expect(await session.turn()).toMatchObject({ systemPrompt: first.systemPrompt, update: update("1 removed", "Removed:", line("임시 규칙")) });
    expect(await session.turn()).toMatchObject({ systemPrompt: first.systemPrompt, update: undefined });
  });

  it("tells a session that started with no memory about the first one, and lists it after the next compaction", async () => {
    const session = load(newSession());
    expect(await session.turn()).toMatchObject({ systemPrompt: BASE, update: undefined });
    await save("응답 언어");
    const told = await session.turn();
    expect(told).toMatchObject({ systemPrompt: BASE, update: update("1 added", "Added:", line("응답 언어")) });
    expect(await session.turn()).toMatchObject({ systemPrompt: BASE, update: undefined });

    session.manager.appendCompaction("요약", told.answerId, 1000);
    expect(await session.turn()).toMatchObject({ systemPrompt: promptListing(line("응답 언어")), update: undefined });
  });

  it("sends the list as it is after a compaction, with nothing to add", async () => {
    await save("응답 언어");
    const session = load(newSession());
    await session.turn();
    await save("배포 요일");
    const told = await session.turn();
    expect(told.update).toBeDefined();

    // Nothing before the last answer is kept, so the update is no longer read.
    session.manager.appendCompaction("요약", told.answerId, 1000);
    const after = await session.turn();
    expect(after).toMatchObject({ systemPrompt: promptListing(line("배포 요일"), line("응답 언어")), update: undefined });
    // The turn after it is back on a list that stays.
    await save("커밋 규칙");
    expect(await session.turn()).toMatchObject({ systemPrompt: after.systemPrompt, update: update("1 added", "Added:", line("커밋 규칙")) });
  });

  it("corrects an update a fork copied from its parent (proposed)", async () => {
    await save("하나");
    await save("둘");
    const parent = load(newSession());
    await parent.turn();
    await remove("하나");
    await remove("둘");
    expect((await parent.turn()).update).toBe(update("2 removed", "Removed:", line("둘"), line("하나")));
    await save("하나");

    // The fork reads the parent's "removed" message, and its own list has the memory again.
    const fork = load(forkOf(parent.manager, "pi-2"));
    expect(await fork.turn()).toMatchObject({ systemPrompt: promptListing(line("하나")), update: update("1 added", "Added:", line("하나")) });
    expect(await fork.turn()).toMatchObject({ systemPrompt: promptListing(line("하나")), update: undefined });
  });

  it("tells a change again after the user went back to before it was told (memory)", async () => {
    await save("응답 언어");
    const session = load(newSession());
    const first = await session.turn();
    await save("배포 요일");
    const told = await session.turn("second");
    expect(told.update).toBeDefined();

    session.manager.branch(first.answerId);
    expect(await session.turn("second, edited")).toMatchObject({ systemPrompt: first.systemPrompt, update: told.update });
  });

  it("sends the list the session has when the memory files cannot be read", async () => {
    await save("응답 언어");
    const manager = newSession();
    const first = await load(manager).turn();
    await save("배포 요일");

    const notes: string[] = [];
    const broken = Object.assign(Object.create(store) as MemoryFileStore, { listFor: async () => { throw new Error("disk"); } });
    const failing = load(manager, { store: broken, log: (message) => { notes.push(message); } });
    expect(await failing.turn()).toMatchObject({ systemPrompt: first.systemPrompt, update: undefined });
    expect(notes).toEqual(["memory index not built"]);
    // The change is told once the files read again.
    expect(await load(manager).turn()).toMatchObject({ systemPrompt: first.systemPrompt, update: update("1 added", "Added:", line("배포 요일")) });
  });
});
