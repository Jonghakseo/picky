import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryFileStore } from "./memory-store.js";
import { MemoryToolbox, toolMemoryId, type AgentMemorySession, type MemoryToolContext, type ToolMemory } from "./memory-tools.js";

const DAY_MS = 86_400_000;
const START = Date.parse("2026-11-01T00:00:00.000Z");
const PROJECT = "github-com-x-y";

let root: string;
let clock: number;
let store: MemoryFileStore;
let toolbox: MemoryToolbox;

/** Session memories kept in an array, the way a Pi session keeps them in its entries. */
function agentSession(id: string | null = "pi-session-1"): AgentMemorySession & { memories: ToolMemory[] } {
  const memories: ToolMemory[] = [];
  return {
    memories,
    sessionId: () => id ?? undefined,
    load: () => [...memories],
    save: (memory) => { memories.push({ scope: "agent", projectId: id, ...memory }); },
    remove: (memory) => { memories.splice(memories.findIndex((candidate) => toolMemoryId(candidate) === toolMemoryId(memory)), 1); },
  };
}

function context(agent: AgentMemorySession = agentSession()): MemoryToolContext {
  return { cwd: "/work/y", agent };
}

const usageOf = async (title: string) => (await store.list()).entries.find((entry) => entry.title === title)!.usage!;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "picky-memory-tools-"));
  clock = START;
  store = new MemoryFileStore({ baseDir: () => root, now: () => clock });
  toolbox = new MemoryToolbox({ store, projectIdOf: async () => PROJECT, now: () => clock });
});

afterEach(async () => {
  await toolbox.accessRecorded();
  await fs.rm(root, { recursive: true, force: true });
});

describe("memory tools", () => {
  it("saves to the scope and topic asked for, and replaces a memory saved again under the same title", async () => {
    const ctx = context();
    const saved = await toolbox.remember({ content: "PR 없이 로컬 main에 머지해요.\n둘째 줄", scope: "project", topic: "Git Workflow.md" }, ctx);
    expect(saved.text).toBe("Memory saved.\nScope: project\nTier: profile\nTopic: git-workflow.md\nTitle: PR 없이 로컬 main에 머지해요.");
    await toolbox.remember({ content: "답은 한국어로 해요.", title: "응답 언어", scope: "user", tier: "log" }, ctx);
    await toolbox.remember({ content: "답은 항상 한국어로 해요.", title: "응답 언어", scope: "user", tier: "log" }, ctx);

    expect((await store.list()).entries.map(({ scope, projectId, topic, title, content, tier }) => ({ scope, projectId, topic, title, content, tier }))).toEqual([
      { scope: "user", projectId: null, topic: "general", title: "응답 언어", content: "답은 항상 한국어로 해요.", tier: "log" },
      { scope: "project", projectId: PROJECT, topic: "git-workflow", title: "PR 없이 로컬 main에 머지해요.", content: "PR 없이 로컬 main에 머지해요.\n둘째 줄", tier: "profile" },
    ]);
    await expect(toolbox.remember({ content: "  ", scope: "user" }, ctx)).rejects.toThrow("content is empty");
  });

  it("names the topic a memory was saved in as the index lists it, when its file was named by hand", async () => {
    await fs.mkdir(path.join(root, "user"));
    await fs.writeFile(path.join(root, "user/Tooling.md"), "# Tooling\n");
    const saved = await toolbox.remember({ content: "본문", title: "도구", scope: "user", topic: "tooling" }, context());
    // `Tooling` on a volume that ignores case, a topic of its own on one that does not.
    const { topic } = (await store.list()).entries.find((entry) => entry.title === "도구")!;
    expect(saved.text).toContain(`Topic: ${topic}.md`);
    expect(saved.details).toMatchObject({ topic });
  });

  it("lists every reachable title in the turn's index, profile first, and leaves other projects out", async () => {
    const agent = agentSession();
    const ctx = context(agent);
    await toolbox.remember({ content: "노트", title: "작업 메모", scope: "project", tier: "note" }, ctx);
    await toolbox.remember({ content: "규칙", title: "응답 언어", scope: "user", topic: "communication" }, ctx);
    await toolbox.remember({ content: "이번 대화만", title: "임시 약속", scope: "agent", tier: "log" }, ctx);
    await store.save({ scope: "project", projectId: "github-com-other-repo", topic: "general", title: "남의 프로젝트", content: "x", tier: "profile" });

    const listing = await toolbox.indexListing(ctx);
    expect(listing.lines).toEqual(["- [user/profile] communication/응답 언어", "- [agent/log] general/임시 약속", "- [project/note] general/작업 메모"]);
    expect(listing.text).toBe([
      "[Memory Layer]",
      "# Memory Index",
      "- [user/profile] communication/응답 언어",
      "- [agent/log] general/임시 약속",
      "- [project/note] general/작업 메모",
      "memory_recall returns profile memories before log and note, while keeping only query matches.",
      "Use memory_recall({ query }) to search, then memory_recall({ id }) for full content. Filters accept scope and tier.",
      "When storing, reuse a listed topic where possible. New memories default to tier 'profile'.",
    ].join("\n"));
    expect(await new MemoryToolbox({ store: new MemoryFileStore({ baseDir: () => path.join(root, "empty") }), projectIdOf: async () => PROJECT }).indexListing(context())).toEqual({ lines: [], text: "" });
  });

  it("cuts a long index at 200 lines and says so", async () => {
    const titles = Array.from({ length: 205 }, (_, index) => `규칙 ${String(index).padStart(3, "0")}`);
    const body = titles.map((title) => `<!-- @entry: ${Buffer.from(title).toString("base64")} -->\n본문\n`).join("\n");
    await fs.mkdir(path.join(root, "user"), { recursive: true });
    await fs.writeFile(path.join(root, "user/general.md"), `# General\n\n${body}`);

    const listing = await toolbox.indexListing(context());
    const lines = listing.text.split("\n");
    // The truncation note is part of the block, not a title a later turn could report as added or removed.
    expect(listing.lines).toHaveLength(199);
    expect(lines[1]).toBe("# Memory Index");
    expect(lines[200]).toBe("- [user/profile] general/규칙 198");
    expect(lines[201]).toBe("... (truncated, use memory_recall for full details)");
    await toolbox.accessRecorded();
    // Only what the index showed counts as shown.
    expect((await usageOf("규칙 198")).indexedSessionCount).toBe(1);
    expect((await usageOf("규칙 199")).indexedSessionCount).toBe(0);
  });

  it("finds memories by query with the ID a later read or forget takes", async () => {
    const ctx = context();
    await toolbox.remember({ content: "릴리즈는 runbook/release.md를 따라요.", title: "릴리즈 절차", scope: "project", tier: "log" }, ctx);
    await toolbox.remember({ content: "릴리즈 전에 QA를 돌려요.", title: "QA 규칙", scope: "user" }, ctx);
    const [qa, release] = (await store.list()).entries;

    const found = await toolbox.recall({ query: "릴리즈" }, ctx);
    expect(found.text).toBe([
      "Found 2 memories:",
      "",
      `- [${qa.memoryId}] [user/profile] general/QA 규칙\n  릴리즈 전에 QA를 돌려요.`,
      `- [${release.memoryId}] [project/log] general/릴리즈 절차\n  릴리즈는 runbook/release.md를 따라요.`,
      "",
      "Use memory_recall with id to view full content.",
    ].join("\n"));
    expect((await toolbox.recall({ query: "릴리즈", scope: "project" }, ctx)).details).toMatchObject({ kind: "recall-query", total: 1 });
    expect((await toolbox.recall({ query: "없는 말" }, ctx)).text).toBe("No matching memories found.");
    expect((await toolbox.list({ tier: "log" }, ctx)).text).toBe("### log\n\n[project Memory]\n## general.md\n- 릴리즈 절차");

    expect((await toolbox.forget({ id: release.memoryId }, ctx)).text).toBe('Deleted from project: general / "릴리즈 절차"');
    expect((await store.list()).entries.map((entry) => entry.title)).toEqual(["QA 규칙"]);
    await expect(toolbox.forget({ id: "000000000000" }, ctx)).rejects.toThrow("Memory not found by ID");
  });

  it("reads one memory in full, says how old it is, and records the read against the session's index", async () => {
    const ctx = context();
    await toolbox.remember({ content: "배포는 화요일이에요.", title: "배포 요일", scope: "user" }, ctx);
    await toolbox.remember({ content: "색인에 실리지 않은 채 읽혀요.", title: "나중 메모", scope: "user", tier: "note" }, ctx);
    const [deploy, later] = (await store.list()).entries;

    expect((await toolbox.recall({ id: deploy.memoryId }, ctx)).text).toBe("[user/profile] general/배포 요일\n\n배포는 화요일이에요.");
    await toolbox.accessRecorded();
    expect(await usageOf("배포 요일")).toMatchObject({ recallCount: 1, usedAfterIndexCount: 0, indexedSessionCount: 0 });

    // Two sessions later the index has listed it; a read then counts as use of the index.
    await toolbox.indexListing(ctx);
    await toolbox.accessRecorded();
    await toolbox.indexListing(ctx);
    await toolbox.accessRecorded();
    clock += 3 * DAY_MS;
    expect((await toolbox.recall({ id: deploy.memoryId }, ctx)).text).toBe(
      "[user/profile] general/배포 요일\nSaved 3 days ago. It records what was true then: check facts that change (code, versions, prices, people's roles, schedules) against the current source before relying on them.\n\n배포는 화요일이에요.",
    );
    await toolbox.accessRecorded();
    expect(await usageOf("배포 요일")).toMatchObject({ recallCount: 2, usedAfterIndexCount: 1, indexedSessionCount: 1, indexedSinceUseCount: 0, lastRecalledAt: new Date(clock).toISOString() });
    expect(await usageOf("나중 메모")).toMatchObject({ recallCount: 0, indexedSessionCount: 1, indexedSinceUseCount: 1 });
    await expect(toolbox.recall({ id: later.memoryId, tier: "profile" }, ctx)).rejects.toThrow("Memory not found with id and supplied filters");
  });

  it("records a session's index once, not on every turn, and tries again after a write that failed", async () => {
    await store.remember({ scope: "user", topic: "general", title: "규칙", content: "본문", tier: "profile" });
    let writes = 0;
    let failing = true;
    const counting = Object.assign(Object.create(store) as MemoryFileStore, {
      recordIndexed: async (...args: Parameters<MemoryFileStore["recordIndexed"]>) => {
        writes += 1;
        if (failing) throw new Error("Memory files are being written by another session.");
        return store.recordIndexed(...args);
      },
    });
    const turns = new MemoryToolbox({ store: counting, projectIdOf: async () => PROJECT, now: () => clock });
    const ctx = context();

    await turns.indexListing(ctx);
    await turns.accessRecorded();
    expect((await usageOf("규칙")).indexedSessionCount).toBe(0);
    failing = false;
    for (let turn = 0; turn < 4; turn += 1) {
      await turns.indexListing(ctx);
      await turns.accessRecorded();
    }
    expect(writes).toBe(2);
    expect((await usageOf("규칙")).indexedSessionCount).toBe(1);
  });

  it("says an entry without a recorded save time is at least as old as its file", async () => {
    await fs.mkdir(path.join(root, "user"), { recursive: true });
    const file = path.join(root, "user/general.md");
    await fs.writeFile(file, `# General\n\n<!-- @entry: ${Buffer.from("옛 규칙").toString("base64")} -->\n본문\n`);
    const old = new Date(START - 12 * DAY_MS);
    await fs.utimes(file, old, old);
    const [entry] = (await store.list()).entries;

    expect((await toolbox.recall({ id: entry.memoryId }, context())).text).toContain("\nSaved at least 12 days ago. ");
  });

  it("keeps a session memory in that session only, and never writes it to disk", async () => {
    const agent = agentSession("pi-session-1");
    const ctx = context(agent);
    await toolbox.remember({ content: "이 대화에서는 반말로.", title: "말투", scope: "agent" }, ctx);
    await toolbox.remember({ content: "이 대화에서는 존댓말로.", title: "말투", scope: "agent" }, ctx);
    expect(agent.memories.map((memory) => memory.content)).toEqual(["이 대화에서는 존댓말로."]);
    expect((await store.list()).entries).toEqual([]);

    const id = toolMemoryId(agent.memories[0]!);
    expect((await toolbox.recall({ id }, ctx)).text).toBe("[agent/profile] general/말투\n\n이 대화에서는 존댓말로.");
    expect((await toolbox.recall({ scope: "agent" }, context(agentSession("pi-session-2")))).text).toBe("No memories stored.");
    await toolbox.forget({ id }, ctx);
    expect(agent.memories).toEqual([]);
    await expect(toolbox.remember({ content: "x", scope: "agent" }, context(agentSession(null)))).rejects.toThrow("agent scope requires an active session");
  });
});
