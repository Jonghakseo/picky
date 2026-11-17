import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryFileStore, memoryEntryId } from "../features/memory/memory-store.js";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createPickyMemoryExtension } from "./picky-memory-extension.js";

type Tool = { name: string; execute: (id: string, params: unknown, signal: undefined, onUpdate: undefined, ctx: unknown) => Promise<{ content: Array<{ text: string }> }> };
type TurnResult = { systemPrompt?: string; message?: { customType: string; content: string; display: boolean; details: unknown } } | undefined;

/** A session without a memory index has no memory section in its prompt. */
const NONE = undefined;
const FOOTER = [
  "memory_recall returns profile memories before log and note, while keeping only query matches.",
  "Use memory_recall({ query }) to search, then memory_recall({ id }) for full content. Filters accept scope and tier.",
  "When storing, reuse a listed topic where possible. New memories default to tier 'profile'.",
];
/** The memory section of the prompt of a session whose frozen index lists these titles. */
const promptListing = (...lines: string[]) => ["[Memory Layer]", "# Memory Index", ...lines, ...FOOTER].join("\n");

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
    /**
     * One turn as Pi runs it: the handlers, then the user's message, then the message a handler asked for, then
     * the answer. Returns what the request carries: the memory section of the system prompt and the memory update
     * told in this turn.
     */
    turn: async (text = "next") => {
      const event = { type: "before_agent_start", systemPromptOptions: { sections: {} as Record<string, string> } };
      const result = await handlers.get("before_agent_start")!(event, ctx);
      // A returned prompt would replace Pi's, and every later section change would rewrite the prompt cache.
      expect(result?.systemPrompt).toBeUndefined();
      expect(Object.keys(event.systemPromptOptions.sections).filter((name) => name !== "memory_layer")).toEqual([]);
      // Pi keeps the prompt in the session file: a section that differs from what the file replays is appended.
      const section = event.systemPromptOptions.sections.memory_layer;
      const framed = section === undefined ? undefined : `<memory_layer>\n${section}\n</memory_layer>`;
      const replayed = getCurrentSystemMessage(manager.buildSessionProjection().messages)?.sections?.memory_layer ?? undefined;
      if (framed !== replayed) manager.appendMessage({ role: "system", content: "", sections: { memory_layer: framed ?? null }, timestamp: Date.now() });
      const userId = manager.appendMessage({ role: "user", content: text, timestamp: Date.now() });
      const updateId = result?.message
        ? manager.appendCustomMessageEntry(result.message.customType, result.message.content, result.message.display, result.message.details)
        : undefined;
      const answerId = manager.appendMessage({
        role: "assistant", content: [{ type: "text", text: "ok" }], api: "test", provider: "test", model: "test", stopReason: "stop", timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      } as never);
      return { systemPrompt: event.systemPromptOptions.sections.memory_layer, update: result?.message?.content, hidden: result?.message?.display === false, userId, updateId, answerId };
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
  it("offers the four memory tools and puts the memory index in the prompt's memory section", async () => {
    const session = load(newSession());
    expect(session.toolNames()).toEqual(["memory_remember", "memory_recall", "memory_forget", "memory_list"]);
    // With no memory there is no section, and nothing is told.
    expect(await load(newSession("pi-0")).turn()).toMatchObject({ systemPrompt: NONE, update: undefined });

    expect(await session.call("memory_remember", { content: "답은 한국어로 해요.", title: "응답 언어", scope: "user" })).toContain("Title: 응답 언어");
    expect(await session.turn()).toMatchObject({ systemPrompt: promptListing("- [user/profile] general/응답 언어"), update: undefined });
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

// The cases the model in tools/memory-index/tla checks, on a real Pi session file. A scenario that names a mode
// fails in that mode of the model.
describe("the memory index a session is given", () => {
  const save = (title: string) => store.remember({ scope: "user", projectId: null, topic: "general", title, content: `${title} 본문`, tier: "profile" });
  const remove = async (title: string) => store.delete((await store.list()).entries.find((entry) => entry.title === title)!.memoryId);
  const line = (title: string) => `- [user/profile] general/${title}`;
  const update = (counts: string, ...rest: string[]) => [`[Memory Layer] Memory index changed since this session last saw it (${counts}). For reference only; not a request.`, ...rest].join("\n");
  /** A list long enough that one changed title is told as an update, not as the whole list again. */
  const seed = async () => { for (const title of ["가", "나", "다"]) await save(title); };
  const seeded = promptListing(line("가"), line("나"), line("다"));

  it("keeps the section the same text when memories change, and tells each change once in a hidden message (live)", async () => {
    await seed();
    const session = load(newSession());
    expect(await session.turn()).toMatchObject({ systemPrompt: seeded, update: undefined });

    // Another Pickle saves a memory, and memory cleanup removes one.
    await save("배포 요일");
    expect(await session.turn()).toMatchObject({ systemPrompt: seeded, update: update("1 added", "Added:", line("배포 요일")), hidden: true });
    expect(await session.turn()).toMatchObject({ systemPrompt: seeded, update: undefined });

    await remove("가");
    await save("커밋 규칙");
    expect(await session.turn()).toMatchObject({ systemPrompt: seeded, update: update("1 added, 1 removed", "Added:", line("커밋 규칙"), "Removed:", line("가")) });
    expect(await session.turn()).toMatchObject({ systemPrompt: seeded, update: undefined });
  });

  it("gives a resumed session the list it had, not the list of the moment", async () => {
    await seed();
    const manager = newSession();
    await load(manager).turn();
    await save("배포 요일");
    await load(manager).turn();

    // The daemon stopped and the file was opened again: a sleeping Pickle woke, or Picky restarted.
    const resumed = load(SessionManager.inMemory("/work/y", undefined, [manager.getHeader()!, ...manager.getEntries()]));
    expect(await resumed.turn()).toMatchObject({ systemPrompt: seeded, update: undefined });
  });

  it("gives a session that started with no memory the list once there is one", async () => {
    const session = load(newSession());
    expect(await session.turn()).toMatchObject({ systemPrompt: NONE, update: undefined });
    await save("응답 언어");
    expect(await session.turn()).toMatchObject({ systemPrompt: promptListing(line("응답 언어")), update: undefined });
    // And takes the section out when the last memory is gone.
    await remove("응답 언어");
    expect(await session.turn()).toMatchObject({ systemPrompt: NONE, update: undefined });
  });

  it("takes back an update a compaction kept when the memory is gone again", async () => {
    await seed();
    const session = load(newSession());
    await session.turn();
    await save("임시 규칙");
    const told = await session.turn();
    expect(told.update).toBe(update("1 added", "Added:", line("임시 규칙")));

    // The memory is removed, and the compaction keeps the message that announced it.
    await remove("임시 규칙");
    session.manager.appendCompaction("요약", told.updateId!, 1000);
    expect(await session.turn()).toMatchObject({ systemPrompt: seeded, update: update("1 removed", "Removed:", line("임시 규칙")) });
    expect(await session.turn()).toMatchObject({ systemPrompt: seeded, update: undefined });
  });

  it("tells a change again after a compaction dropped the update, and sends the whole list only when most of it differs", async () => {
    await seed();
    const session = load(newSession());
    await session.turn();
    await save("배포 요일");
    const told = await session.turn();
    expect(told.update).toBe(update("1 added", "Added:", line("배포 요일")));

    // Nothing before the last answer is kept, so the update is no longer read. One title of three: an update again.
    session.manager.appendCompaction("요약", told.answerId, 1000);
    expect(await session.turn()).toMatchObject({ systemPrompt: seeded, update: update("1 added", "Added:", line("배포 요일")) });

    // Memory cleanup then rewrites most of the list, and the next compaction drops what was told about it.
    await remove("가");
    await remove("나");
    await save("커밋 규칙");
    const rewritten = await session.turn();
    expect(rewritten).toMatchObject({ systemPrompt: seeded, update: update("1 added, 2 removed", "Added:", line("커밋 규칙"), "Removed:", line("가"), line("나")) });
    session.manager.appendCompaction("요약", rewritten.answerId, 1000);
    const current = promptListing(line("다"), line("배포 요일"), line("커밋 규칙"));
    expect(await session.turn()).toMatchObject({ systemPrompt: current, update: undefined });
    expect(await session.turn()).toMatchObject({ systemPrompt: current, update: undefined });
  });

  it("tells a fork that the session memories of its parent are not its own", async () => {
    await seed();
    const parent = load(newSession());
    await parent.call("memory_remember", { content: "이 대화에서만", title: "임시 약속", scope: "agent" });
    const listed = promptListing("- [agent/profile] general/임시 약속", line("가"), line("나"), line("다"));
    expect(await parent.turn()).toMatchObject({ systemPrompt: listed, update: undefined });

    // A session started from a copy of the file reads the parent's list, and cannot read that memory.
    const fork = load(forkOf(parent.manager, "pi-2"));
    expect(await fork.turn()).toMatchObject({ systemPrompt: listed, update: update("1 removed", "Removed:", "- [agent/profile] general/임시 약속") });
    expect(await fork.turn()).toMatchObject({ systemPrompt: listed, update: undefined });
  });

  it("tells a change again after the user went back to before it was told", async () => {
    await seed();
    const session = load(newSession());
    const first = await session.turn();
    await save("배포 요일");
    const told = await session.turn("second");
    expect(told.update).toBeDefined();

    session.manager.branch(first.answerId);
    expect(await session.turn("second, edited")).toMatchObject({ systemPrompt: seeded, update: told.update });
  });

  it("keeps the section the session has when the memory files cannot be read", async () => {
    await seed();
    const manager = newSession();
    await load(manager).turn();
    await save("배포 요일");

    const notes: string[] = [];
    const broken = Object.assign(Object.create(store) as MemoryFileStore, { listFor: async () => { throw new Error("disk"); } });
    const failing = load(manager, { store: broken, log: (message) => { notes.push(message); } });
    expect(await failing.turn()).toMatchObject({ systemPrompt: seeded, update: undefined });
    expect(notes).toEqual(["memory index not built"]);
    // The change is told once the files read again.
    expect(await load(manager).turn()).toMatchObject({ systemPrompt: seeded, update: update("1 added", "Added:", line("배포 요일")) });
  });

  // A session of the build of 2026-11-15: the list was shown by a replaced prompt and is not in the session file.
  // The file holds a `picky-memory-index` entry with the list frozen then, and the updates told since.
  function sessionOfTheEarlierBuild(frozen: string[], updates: Array<{ added: string[]; removed: string[] }>) {
    const manager = newSession();
    manager.appendCustomEntry("picky-memory-index", { schemaVersion: 1, ownerSessionId: "pi-1", lines: frozen, text: `\n\n${promptListing(...frozen)}` });
    manager.appendMessage({ role: "system", content: "", sections: { cwd: "<cwd>\n/work/y\n</cwd>" }, timestamp: Date.now() });
    manager.appendMessage({ role: "user", content: "earlier", timestamp: Date.now() });
    for (const change of updates) manager.appendCustomMessageEntry("picky-memory-index-update", "[Memory Layer] Memory index changed", false, { schemaVersion: 1, ...change });
    return manager;
  }

  it("gives a session of the earlier build the list as it is now, not the one frozen before its updates (marker)", async () => {
    await save("나");
    await save("다");
    // Frozen with 가, 나, 다; then told that 가 was removed. The frozen list must not bring 가 back.
    const session = load(sessionOfTheEarlierBuild([line("가"), line("나"), line("다")], [{ added: [], removed: [line("가")] }]));
    expect(await session.turn()).toMatchObject({ systemPrompt: promptListing(line("나"), line("다")), update: undefined });
    expect(await session.turn()).toMatchObject({ systemPrompt: promptListing(line("나"), line("다")), update: undefined });
  });

  it("names a title that only a reader of a replaced prompt would still believe", async () => {
    await save("나");
    // Told that 임시 was added, and it is gone since. Read in order, the new list settles it. Where another
    // extension replaces the prompt, the list leads the request and the old update follows it.
    const session = load(sessionOfTheEarlierBuild([line("나")], [{ added: [line("임시")], removed: [] }]));
    expect(await session.turn()).toMatchObject({ systemPrompt: promptListing(line("나")), update: update("1 removed", "Removed:", line("임시")) });
    expect(await session.turn()).toMatchObject({ systemPrompt: promptListing(line("나")), update: undefined });
  });
});
