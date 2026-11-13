import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryFileStore, memoryEntryId } from "../features/memory/memory-store.js";
import { createPickyMemoryExtension } from "./picky-memory-extension.js";

type Entry = { type: "custom"; customType: string; data: unknown };
type Tool = { name: string; execute: (id: string, params: unknown, signal: undefined, onUpdate: undefined, ctx: unknown) => Promise<{ content: Array<{ text: string }> }> };

/** The slice of Pi's extension API the memory extension uses, over one session's entries. */
function fakeSession(sessionId: string, entries: Entry[] = []) {
  const tools = new Map<string, Tool>();
  const handlers = new Map<string, (event: unknown, ctx: unknown) => Promise<{ systemPrompt?: string } | undefined>>();
  const ctx = { cwd: "/work/y", sessionManager: { getSessionId: () => sessionId, getEntries: () => entries } };
  const pi = {
    registerTool: (tool: Tool) => { tools.set(tool.name, tool); },
    on: (event: string, handler: never) => { handlers.set(event, handler); },
    appendEntry: (customType: string, data: unknown) => { entries.push({ type: "custom", customType, data }); },
  };
  return {
    pi,
    entries,
    toolNames: () => [...tools.keys()],
    call: async (name: string, params: unknown) => (await tools.get(name)!.execute("call", params, undefined, undefined, ctx)).content[0]!.text,
    startTurn: (systemPrompt: string) => handlers.get("before_agent_start")!({ type: "before_agent_start", systemPrompt }, ctx),
  };
}

let root: string;
let store: MemoryFileStore;

function load(session: ReturnType<typeof fakeSession>) {
  const extension = createPickyMemoryExtension({ store, projectIdOf: async () => "github-com-x-y" }, "picky-session");
  if (typeof extension === "function") throw new Error("expected a named inline extension");
  void extension.factory(session.pi as never);
  return session;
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
  it("offers the four memory tools and appends the memory index to each turn's system prompt", async () => {
    const session = load(fakeSession("pi-1"));
    expect(session.toolNames()).toEqual(["memory_remember", "memory_recall", "memory_forget", "memory_list"]);
    expect(await session.startTurn("BASE")).toBeUndefined();

    expect(await session.call("memory_remember", { content: "답은 한국어로 해요.", title: "응답 언어", scope: "user" })).toContain("Title: 응답 언어");
    const turn = await session.startTurn("BASE");
    expect(turn?.systemPrompt).toBe([
      "BASE", "", "[Memory Layer]", "# Memory Index", "- [user/profile] general/응답 언어",
      "memory_recall returns profile memories before log and note, while keeping only query matches.",
      "Use memory_recall({ query }) to search, then memory_recall({ id }) for full content. Filters accept scope and tier.",
      "When storing, reuse a listed topic where possible. New memories default to tier 'profile'.",
    ].join("\n"));
    await expect(session.call("memory_recall", { id: "000000000000" })).rejects.toThrow("Recall failed: Memory not found with id and supplied filters: 000000000000");
  });

  it("reads session memories the Memory Layer extension saved, and hides them from a fork", async () => {
    // Entries as `@ryan_nookpi/pi-extension-memory-layer` 0.7.0 appends them.
    const saved: Entry[] = [
      { type: "custom", customType: "memory-layer-agent", data: { schemaVersion: 1, ownerSessionId: "pi-1", topic: "general", title: "말투", content: "이 대화에서는 존댓말로.", tier: "profile" } },
      { type: "custom", customType: "memory-layer-agent", data: { schemaVersion: 1, ownerSessionId: "pi-1", topic: "general", title: "지운 것", content: "x", tier: "note" } },
      { type: "custom", customType: "memory-layer-agent-delete", data: { schemaVersion: 1, ownerSessionId: "pi-1", id: memoryEntryId("agent", "pi-1", "general", "지운 것", "x") } },
    ];
    const session = load(fakeSession("pi-1", saved));
    expect(await session.call("memory_list", { scope: "agent" })).toBe("### profile\n\n[agent Memory]\n## general.md\n- 말투");

    await session.call("memory_remember", { content: "새 약속", title: "약속", scope: "agent", tier: "log" });
    expect(session.entries.at(-1)).toEqual({ type: "custom", customType: "memory-layer-agent", data: { schemaVersion: 1, ownerSessionId: "pi-1", topic: "general", title: "약속", content: "새 약속", tier: "log" } });

    const fork = load(fakeSession("pi-2", [...session.entries]));
    expect(await fork.call("memory_list", { scope: "agent" })).toBe("No active memories.");
    expect((await store.list()).entries).toEqual([]);
  });
});
