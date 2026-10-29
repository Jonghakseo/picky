import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PickyAgentSession, PickySessionMessage } from "../../protocol.js";
import { MemoryFileStore, type MemoryDraft, type MemoryEntry } from "../memory/memory-store.js";
import { MIN_NEW_CONVERSATIONS, MemoryDreamingService, QUIET_MS, type MemoryDreamingCompleter } from "./dreaming-service.js";
import { MemoryDreamingStore } from "./dreaming-store.js";
import { MEMORY_CLEANUP_TOOL } from "./principles.js";
import { parseProposedChanges } from "./proposal.js";
import type { MemoryDreamingState } from "./schema.js";

const NOW = new Date("2026-10-18T03:00:00.000Z");
const GITHUB_TOKEN = `ghp_${"A".repeat(36)}`;

let root: string;
let memory: MemoryFileStore;
let sessions: PickyAgentSession[];
let installed: boolean;
let now: Date;

class FakeModel implements MemoryDreamingCompleter {
  prompts: string[] = [];
  tools: (string | undefined)[] = [];
  constructor(public reply: (entries: MemoryEntry[]) => string | Promise<string>) {}
  async complete(input: { prompt: string; tool?: { name: string } }): Promise<string> {
    this.prompts.push(input.prompt);
    this.tools.push(input.tool?.name);
    return this.reply((await memory.list()).entries);
  }
}

function draft(title: string, content: string, overrides: Partial<MemoryDraft> = {}): MemoryDraft {
  return { scope: "user", projectId: null, topic: "general", title, content, tier: "profile", ...overrides };
}

function session(id: string, updatedAt: string, text: string): PickyAgentSession {
  return {
    id, title: `Pickle ${id}`, cwd: "/tmp/project", status: "completed", createdAt: updatedAt, updatedAt,
    messages: [{ id: `${id}-m`, kind: "user_text", originatedBy: "user", createdAt: updatedAt, text }],
  } as unknown as PickyAgentSession;
}

function service(model: MemoryDreamingCompleter, mainMessages: PickySessionMessage[] = []): MemoryDreamingService {
  return new MemoryDreamingService({
    memory,
    store: new MemoryDreamingStore(path.join(root, "state")),
    completer: model,
    conversations: { sessions: async () => sessions, mainMessages: async () => mainMessages },
    isMemoryLayerInstalled: () => installed,
    now: () => now,
    logger: () => {},
  });
}

async function settled(dreaming: MemoryDreamingService): Promise<MemoryDreamingState> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const state = await dreaming.snapshot();
    if (!state.running && state.lastRun) return state;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("cleanup did not finish");
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "picky-dreaming-"));
  memory = new MemoryFileStore({ baseDir: () => path.join(root, "memory") });
  sessions = [];
  installed = true;
  now = NOW;
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("MemoryDreamingService", () => {
  it("removes a secret without review and never sends its value to the model", async () => {
    await memory.save(draft("GitHub 토큰 위치", `배포 스크립트는 ${GITHUB_TOKEN} 토큰을 써요.`));
    const model = new FakeModel(() => "{\"changes\": []}");
    const dreaming = service(model);

    await dreaming.runNow();
    const state = await settled(dreaming);

    const [entry] = (await memory.list()).entries;
    expect(entry?.content).toBe("배포 스크립트는 [redacted] 토큰을 써요.");
    expect(model.prompts.join("\n")).not.toContain(GITHUB_TOKEN);
    expect(model.tools).toEqual(["submit_memory_changes"]);
    expect(state.lastRun).toMatchObject({ outcome: "autoApplied", autoAppliedCount: 1 });
    expect(state.proposal).toBeNull();
    expect(state.undo).toMatchObject({ source: "auto", changeCount: 1 });
    // The Hub can list what changed, but the state it receives never carries the secret.
    expect(state.undo?.changes?.map((change) => change.kind)).toEqual(["redact"]);
    expect(JSON.stringify(state)).not.toContain(GITHUB_TOKEN);
  });

  it("applies a verified duplicate merge, but keeps a rewriting merge for review without touching memory", async () => {
    const a = await memory.save(draft("pnpm 쓰기", "이 저장소에서는 pnpm을 써요."));
    const b = await memory.save(draft("pnpm 사용", "이 저장소에서는 pnpm을 써요.", { tier: "log" }));
    const c = await memory.save(draft("앱 재시작 금지", "앱은 허락받고 재시작해요.", { topic: "workflow" }));
    const d = await memory.save(draft("tmux 재빌드 금지", "tmux 재빌드는 지시할 때만 해요.", { topic: "workflow" }));
    const model = new FakeModel(() => JSON.stringify({ changes: [
      { kind: "merge", principle: "duplicate", removeIds: [a.memoryId, b.memoryId], memory: draft("pnpm 쓰기", "이 저장소에서는 pnpm을 써요."), title: "pnpm 중복", reason: "같은 내용", evidence: "메모리 2개" },
      { kind: "merge", principle: "consolidate", removeIds: [c.memoryId, d.memoryId], memory: draft("재시작·재빌드는 지시할 때만", "앱 재시작과 tmux 재빌드는 사용자가 지시할 때만 해요.", { topic: "workflow" }), title: "재시작 규칙 합치기", reason: "같은 규칙", evidence: "메모리 2개" },
    ] }));
    const dreaming = service(model);

    await dreaming.runNow();
    const state = await settled(dreaming);

    const titles = (await memory.list()).entries.map((entry) => entry.title).sort();
    expect(titles).toEqual(["pnpm 쓰기", "tmux 재빌드 금지", "앱 재시작 금지"]);
    expect(state.lastRun).toMatchObject({ outcome: "proposed", autoAppliedCount: 1, proposedCount: 1 });
    expect(state.proposal?.changes.map((change) => change.title)).toEqual(["재시작 규칙 합치기"]);
  });

  it("applies the selected proposal, skips a change whose memory was edited meanwhile, and undoes the batch", async () => {
    const a = await memory.save(draft("릴리즈 규칙", "베타는 숫자만 올려요."));
    const b = await memory.save(draft("오래된 기획", "설정 격리는 미적용이에요.", { tier: "log" }));
    const model = new FakeModel(() => JSON.stringify({ changes: [
      { kind: "update", principle: "stale", removeIds: [a.memoryId], memory: draft("릴리즈 규칙", "베타는 X.Y.Z-beta.N으로 올려요."), title: "릴리즈 규칙 갱신", reason: "", evidence: "" },
      { kind: "delete", principle: "lowValue", removeIds: [b.memoryId], memory: null, title: "오래된 기획 삭제", reason: "", evidence: "" },
      { kind: "add", principle: "new", removeIds: [], memory: draft("시안 먼저", "UI 변경은 시안을 먼저 보여 줘요."), title: "시안 먼저", reason: "", evidence: "" },
    ] }));
    const dreaming = service(model);
    await dreaming.runNow();
    const proposal = (await settled(dreaming)).proposal!;
    expect((await memory.list()).entries).toHaveLength(2);

    // The user edits the memory the delete targets before applying.
    await memory.save(draft("오래된 기획", "설정 격리는 보류예요.", { tier: "log" }), b.memoryId);
    const stale = (await dreaming.snapshot()).proposal!.changes.find((change) => change.kind === "delete");
    expect(stale?.stale).toBe(true);

    await dreaming.applyProposal(proposal.id, proposal.changes.map((change) => change.id));
    const after = await dreaming.snapshot();
    const contents = (await memory.list()).entries.map((entry) => entry.content).sort();
    expect(contents).toEqual(["UI 변경은 시안을 먼저 보여 줘요.", "베타는 X.Y.Z-beta.N으로 올려요.", "설정 격리는 보류예요."]);
    expect(after.proposal).toBeNull();
    expect(after.undo).toMatchObject({ source: "review", changeCount: 2 });

    await dreaming.undo(after.undo!.backupId);
    const restored = (await memory.list()).entries.map((entry) => entry.content).sort();
    expect(restored).toEqual(["베타는 숫자만 올려요.", "설정 격리는 보류예요."]);
    expect((await dreaming.snapshot()).undo).toBeNull();
  });

  it("keeps secrets removed and reports the failure when the model fails", async () => {
    await memory.save(draft("슬랙 봇", `토큰은 xoxb-${"1".repeat(12)}-${"2".repeat(12)}-abcdef 예요.`));
    const dreaming = service(new FakeModel(() => { throw new Error("model offline"); }));

    await dreaming.runNow();
    const state = await settled(dreaming);

    expect(state.lastRun).toMatchObject({ outcome: "failed", errorMessage: "model offline", autoAppliedCount: 1 });
    expect((await memory.list()).entries[0]?.content).toContain("[redacted]");
  });

  it("runs on its own only when enabled by default, after enough new conversations and a quiet period", async () => {
    await memory.save(draft("규칙", "내용"));
    const model = new FakeModel(() => "{\"changes\": []}");
    const quietAt = new Date(NOW.getTime() - QUIET_MS - 1_000).toISOString();
    sessions = Array.from({ length: MIN_NEW_CONVERSATIONS - 1 }, (_, index) => session(`s${index}`, quietAt, "작업 요청"));

    installed = false;
    const notInstalled = service(model);
    sessions.push(session("extra", quietAt, "하나 더"));
    await notInstalled.tick();
    expect(model.prompts).toHaveLength(0);
    expect((await notInstalled.snapshot()).enabled).toBe(false);

    installed = true;
    sessions.pop();
    const dreaming = service(model);
    expect((await dreaming.snapshot()).enabled).toBe(true);
    await dreaming.tick(); // one conversation short
    expect(model.prompts).toHaveLength(0);

    sessions.push(session("busy", new Date(NOW.getTime() - 60_000).toISOString(), "방금 한 일"));
    await dreaming.tick(); // enough conversations, but one was active a minute ago
    expect(model.prompts).toHaveLength(0);

    sessions[sessions.length - 1] = session("busy", quietAt, "방금 한 일");
    await dreaming.tick();
    expect(model.prompts).toHaveLength(1);
    expect((await dreaming.snapshot()).lastRun?.sessionsReviewed).toBe(MIN_NEW_CONVERSATIONS);

    await dreaming.setEnabled(false);
    now = new Date(NOW.getTime() + 48 * 60 * 60_000);
    sessions = sessions.map((entry, index) => session(entry.id, new Date(now.getTime() - QUIET_MS - index).toISOString(), "새 요청"));
    await dreaming.tick();
    expect(model.prompts).toHaveLength(1);
  });
});

describe("MEMORY_CLEANUP_TOOL", () => {
  // Providers enforce a strict tool only when every object lists all its properties as required and allows no others.
  it("has a schema that strict tool use accepts", () => {
    const objects: Record<string, unknown>[] = [];
    const walk = (node: unknown) => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (!node || typeof node !== "object") return;
      const record = node as Record<string, unknown>;
      if (record.type === "object" && record.properties) objects.push(record);
      Object.values(record).forEach(walk);
    };
    walk(MEMORY_CLEANUP_TOOL.parameters);
    expect(objects.length).toBeGreaterThanOrEqual(3);
    for (const object of objects) {
      expect(object.additionalProperties).toBe(false);
      expect([...(object.required as string[])].sort()).toEqual(Object.keys(object.properties as object).sort());
    }
  });
});

describe("parseProposedChanges", () => {
  it("drops changes that name unknown memories, have the wrong shape, or reuse a memory another change claims", async () => {
    const a = await memory.save(draft("하나", "내용 하나"));
    const b = await memory.save(draft("둘", "내용 둘"));
    const snapshot = await memory.list();
    const reply = `설명 문장\n\`\`\`json\n${JSON.stringify({ changes: [
      { kind: "delete", principle: "lowValue", removeIds: ["missing"], memory: null, title: "없는 메모리" },
      { kind: "merge", principle: "consolidate", removeIds: [a.memoryId], memory: draft("x", "y"), title: "하나뿐인 병합" },
      { kind: "delete", principle: "lowValue", removeIds: [b.memoryId], memory: null, title: "둘 삭제" },
      { kind: "update", principle: "stale", removeIds: [b.memoryId], memory: draft("둘", "새 내용"), title: "이미 쓴 메모리" },
      { kind: "update", principle: "secret", removeIds: [a.memoryId], memory: draft("하나", "x"), title: "모델이 정한 비밀값" },
    ] })}\n\`\`\``;

    expect(parseProposedChanges(reply, snapshot).map((change) => change.title)).toEqual(["둘 삭제"]);
    expect(() => parseProposedChanges("모르겠어요", snapshot)).toThrow();
  });
});
