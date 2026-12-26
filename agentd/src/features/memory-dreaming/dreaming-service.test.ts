import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PickyAgentSession } from "../../protocol.js";
import { MemoryFileStore, type MemoryDraft, type MemoryEntry } from "../memory/memory-store.js";
import { MAX_PENDING_COMPACTIONS } from "./cleanup-plan.js";
import { compactionsIn, type CompactionRecord } from "./compaction-sources.js";
import type { DocsTool } from "./docs-tools.js";
import { IDLE_MS, MAX_CONSECUTIVE_FAILURES, MemoryDreamingService, RUN_INTERVAL_MS, type MemoryDreamingCompleter } from "./dreaming-service.js";
import { MemoryDreamingStore } from "./dreaming-store.js";
import { MEMORY_CLEANUP_TOOL } from "./principles.js";
import { parseProposedChanges } from "./proposal.js";
import type { MemoryDreamingState } from "./schema.js";

const NOW = new Date("2026-10-18T03:00:00.000Z");
const GITHUB_TOKEN = `ghp_${"A".repeat(36)}`;

let root: string;
let memory: MemoryFileStore;
let compactions: CompactionRecord[];
let activity: { lastActivityAt: number; anyRunning: boolean };
let now: Date;
let globalDocs: string[];
let workingFolders: string[];
/** Working folder → Memory Layer project id, as git would resolve it. */
const PROJECTS: Record<string, string> = { "/work/site": "github-com-x-site", "/work/app": "github-com-x-app" };

class FakeModel implements MemoryDreamingCompleter {
  prompts: string[] = [];
  tools: (string | undefined)[] = [];
  maxTokens: (number | undefined)[] = [];
  helperNames: string[][] = [];
  constructor(public reply: (entries: MemoryEntry[], prompt: string, helpers: readonly DocsTool[]) => string | Promise<string>) {}
  async complete(input: { prompt: string; maxTokens?: number; tool?: { name: string }; helpers?: readonly DocsTool[] }): Promise<string> {
    this.prompts.push(input.prompt);
    this.tools.push(input.tool?.name);
    this.maxTokens.push(input.maxTokens);
    this.helperNames.push((input.helpers ?? []).map((helper) => helper.name));
    return this.reply((await memory.list()).entries, input.prompt, input.helpers ?? []);
  }
}

function compaction(id: string, at: string, cwd?: string, summary = `summary ${id}`): CompactionRecord {
  return { id: `${id}:m`, sessionTitle: `Pickle ${id}`, ...(cwd ? { cwd } : {}), at, summary };
}

const idle = () => ({ lastActivityAt: now.getTime() - IDLE_MS - 1_000, anyRunning: false });

function draft(title: string, content: string, overrides: Partial<MemoryDraft> = {}): MemoryDraft {
  return { scope: "user", projectId: null, topic: "general", title, content, tier: "profile", ...overrides };
}

function service(model: MemoryDreamingCompleter): MemoryDreamingService {
  return new MemoryDreamingService({
    memory,
    store: new MemoryDreamingStore(path.join(root, "state")),
    completer: model,
    compactions: { compactions: async () => compactions, activity: async () => activity, workingFolders: async () => workingFolders },
    projectIdOf: async (cwd) => PROJECTS[cwd] ?? "local-0000",
    globalDocFolders: globalDocs,
    repositoryRootOf: async (cwd) => cwd,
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
  compactions = [];
  globalDocs = [];
  workingFolders = [];
  now = NOW;
  activity = idle();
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

  it("tells the model which memories went unread, takes its deletion advice to review only, and stops marking the ones the user keeps", async () => {
    let clock = NOW.getTime() - 40 * 86_400_000;
    memory = new MemoryFileStore({ baseDir: () => path.join(root, "memory"), now: () => clock });
    const unread = await memory.save(draft("지난 실험 메모", "임시 플래그를 켰어요.", { tier: "note" }));
    const rule = await memory.save(draft("커밋은 영어로", "커밋 메시지는 영어로 써요.", { tier: "note" }));
    const read = await memory.save(draft("읽히는 메모", "배포는 화요일이에요.", { tier: "note" }));
    for (let session = 0; session < 5; session += 1) await memory.recordIndexed(`session-${session}`, [unread, rule, read]);
    clock = NOW.getTime();
    await memory.recordRecall(read, true);
    // The model deletes the finished experiment, leaves the unread rule alone, and wrongly calls a read memory unused.
    const advice = (id: string, title: string) => ({ kind: "delete", principle: "unused", removeIds: [id], memory: null, title, reason: "끝난 실험 기록이고 40일 동안 대화 5개에서 읽히지 않았어요.", evidence: "" });
    const model = new FakeModel(() => JSON.stringify({ changes: [advice(unread.memoryId, "지난 실험 메모 삭제"), advice(read.memoryId, "읽히는 메모 삭제")] }));
    const dreaming = service(model);

    await dreaming.runNow();
    const state = await settled(dreaming);
    const sent = model.prompts[0]!.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as { id: string; unused?: unknown });
    expect(Object.fromEntries(sent.map((line) => [line.id, line.unused]))).toEqual({
      [unread.memoryId]: { days: 40, shownInConversations: 5, savedDaysAgo: 40 },
      [rule.memoryId]: { days: 40, shownInConversations: 5, savedDaysAgo: 40 },
      [read.memoryId]: undefined,
    });
    expect(state.lastRun).toMatchObject({ outcome: "proposed", autoAppliedCount: 0, proposedCount: 1 });
    expect(state.proposal?.changes.map(({ kind, principle, title, removes }) => ({ kind, principle, title, ids: removes.map((entry) => entry.memoryId) })))
      .toEqual([{ kind: "delete", principle: "unused", title: "지난 실험 메모 삭제", ids: [unread.memoryId] }]);
    expect((await memory.list()).entries).toHaveLength(3);

    // Closing the review without deleting is a decision to keep it: the next cleanup no longer marks it.
    await dreaming.discardProposal(state.proposal!.id);
    expect((await memory.list()).entries).toHaveLength(3);
    now = new Date(NOW.getTime() + 60_000);
    model.reply = () => "{\"changes\": []}";
    await dreaming.runNow();
    for (let attempt = 0; attempt < 200 && (await dreaming.snapshot()).lastRun?.finishedAt !== now.toISOString(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    const again = model.prompts.at(-1)!.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as { id: string; unused?: unknown });
    expect(again.filter((line) => line.unused).map((line) => line.id)).toEqual([rule.memoryId]);
  });

  it("drops what a memory's lock forbids, tells the model, and keeps a suggestion locked afterwards from being applied", async () => {
    const pinned = await memory.save(draft("제품 저장소 경로", "작업은 전용 worktree에서 해요."));
    const other = await memory.save(draft("지난 배포 메모", "10월 배포가 끝났어요.", { tier: "note" }));
    await memory.save(draft("사이트 규칙", "사이트에서만", { scope: "project", projectId: "github-com-x-site" }));
    await memory.setLocks(pinned.memoryId, { move: true, edit: false, delete: false });
    compactions = [compaction("site", "2026-10-18T02:00:00.000Z", "/work/site")];
    // The lock forbids the move. Rewriting the same memory in place is still allowed, and so is deleting the other one.
    const model = new FakeModel(() => JSON.stringify({ changes: [
      { kind: "move", principle: "scope", removeIds: [pinned.memoryId], memory: draft("제품 저장소 경로", "작업은 전용 worktree에서 해요.", { scope: "project", projectId: "github-com-x-site" }), title: "프로젝트로 옮기기", reason: "", evidence: "" },
      { kind: "update", principle: "stale", removeIds: [pinned.memoryId], memory: draft("제품 저장소 경로", "작업은 항상 전용 worktree에서 해요."), title: "문장 다듬기", reason: "", evidence: "" },
      { kind: "delete", principle: "lowValue", removeIds: [other.memoryId], memory: null, title: "지난 배포 메모 삭제", reason: "", evidence: "" },
    ] }));
    const dreaming = service(model);

    await dreaming.tick();
    const state = await dreaming.snapshot();

    const sent = model.prompts[0]!.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as { id: string; locked?: string[] });
    expect(sent.find((line) => line.id === pinned.memoryId)?.locked).toEqual(["move"]);
    expect(sent.find((line) => line.id === other.memoryId)?.locked).toBeUndefined();
    expect(state.lastRun).toMatchObject({ outcome: "proposed", proposedCount: 2, lockedOutCount: 1 });
    expect(state.proposal?.changes.map((change) => change.title)).toEqual(["문장 다듬기", "지난 배포 메모 삭제"]);
    expect(state.proposal?.changes.map((change) => change.locked)).toEqual([undefined, undefined]);

    // Locking a memory during the review takes its suggestion out, whatever the app then selects.
    await memory.setLocks(other.memoryId, { move: false, edit: false, delete: true });
    const reviewed = await dreaming.snapshot();
    expect(reviewed.proposal?.changes.map((change) => change.locked)).toEqual([undefined, "delete"]);
    const result = await dreaming.applyProposal(reviewed.proposal!.id, reviewed.proposal!.changes.map((change) => change.id));
    expect(result.applied).toBe(1);
    const after = (await memory.list()).entries;
    expect(after.map((entry) => entry.title).sort()).toEqual(["사이트 규칙", "제품 저장소 경로", "지난 배포 메모"]);
    // The rewritten memory keeps its lock.
    expect(after.find((entry) => entry.title === "제품 저장소 경로")).toMatchObject({ content: "작업은 항상 전용 worktree에서 해요.", locks: { move: true, edit: false, delete: false } });
  });

  it("gives the user's cleanup rules to every pass as instructions, and keeps them across a restart", async () => {
    await memory.save(draft("공통 규칙", "모든 곳에서"));
    compactions = [compaction("main", "2026-10-18T01:00:00.000Z")];
    const model = new FakeModel(() => "{\"changes\": []}");
    const dreaming = service(model);

    await dreaming.addRule("  저장소 경로 규칙은\n공통 범위에 둔다.  ", "제품 경로 규칙의 프로젝트 범위 지정");
    await dreaming.addRule("회의의 일회성 결정은 메모리로 만들지 않는다.");
    await expect(dreaming.addRule("   ")).rejects.toThrow();
    await expect(dreaming.addRule("가".repeat(501))).rejects.toThrow();
    const [first, second] = (await dreaming.snapshot()).rules;
    expect(first).toMatchObject({ text: "저장소 경로 규칙은 공통 범위에 둔다.", origin: "제품 경로 규칙의 프로젝트 범위 지정", createdAt: NOW.toISOString() });
    expect(second).toMatchObject({ origin: null });
    await dreaming.updateRule(first!.id, "저장소 경로와 worktree 규칙은 공통 범위에 둔다.");
    await dreaming.removeRule(second!.id);
    await expect(dreaming.updateRule(second!.id, "없는 규칙")).rejects.toThrow();

    // A new service on the same folder is the daemon after a restart.
    const restarted = service(model);
    await restarted.tick();
    expect((await restarted.snapshot()).rules.map((rule) => rule.text)).toEqual(["저장소 경로와 worktree 규칙은 공통 범위에 둔다."]);
    expect(model.prompts[0]).toContain("# The user's cleanup rules (instructions: follow them)\n- 저장소 경로와 worktree 규칙은 공통 범위에 둔다.");
    expect(model.prompts[0]).not.toContain("회의의 일회성 결정");
  });

  it("deletes an unused memory only when the user applies the advice, and can undo that", async () => {
    let clock = NOW.getTime() - 40 * 86_400_000;
    memory = new MemoryFileStore({ baseDir: () => path.join(root, "memory"), now: () => clock });
    const unread = await memory.save(draft("지난 실험 메모", "임시 플래그를 켰어요.", { tier: "note" }));
    for (let session = 0; session < 5; session += 1) await memory.recordIndexed(`session-${session}`, [unread]);
    clock = NOW.getTime();
    const dreaming = service(new FakeModel(() => JSON.stringify({ changes: [
      { kind: "delete", principle: "unused", removeIds: [unread.memoryId], memory: null, title: "지난 실험 메모 삭제", reason: "끝난 실험이에요.", evidence: "" },
    ] })));
    await dreaming.runNow();
    const proposal = (await settled(dreaming)).proposal!;

    await dreaming.applyProposal(proposal.id, proposal.changes.map((change) => change.id));
    expect((await memory.list()).entries).toEqual([]);
    await dreaming.undo((await dreaming.snapshot()).undo!.backupId);
    expect((await memory.list()).entries.map((entry) => entry.title)).toEqual(["지난 실험 메모"]);
  });

  it("keeps secrets removed and reports the failure when the model fails", async () => {
    await memory.save(draft("슬랙 봇", `토큰은 xoxb-${"1".repeat(12)}-${"2".repeat(12)}-abcdef 예요.`));
    const dreaming = service(new FakeModel(() => { throw new Error("model offline"); }));

    await dreaming.runNow();
    const state = await settled(dreaming);

    expect(state.lastRun).toMatchObject({ outcome: "failed", errorMessage: "model offline", autoAppliedCount: 1 });
    expect((await memory.list()).entries[0]?.content).toContain("[redacted]");
  });

  it("runs on its own only after a compaction, once Picky is idle and the interval has passed", async () => {
    await memory.save(draft("규칙", "내용"));
    const model = new FakeModel(() => "{\"changes\": []}");
    const dreaming = service(model);
    expect((await dreaming.snapshot()).enabled).toBe(true);

    await dreaming.tick(); // nothing compacted yet
    expect(model.prompts).toHaveLength(0);

    compactions = [compaction("a", "2026-10-18T02:00:00.000Z")];
    activity = { lastActivityAt: now.getTime() - 60_000, anyRunning: false };
    await dreaming.tick(); // queued, but a conversation was active a minute ago
    expect(model.prompts).toHaveLength(0);
    expect((await dreaming.snapshot()).pendingCompactions).toBe(1);

    activity = { ...idle(), anyRunning: true };
    await dreaming.tick(); // a Pickle is still working
    expect(model.prompts).toHaveLength(0);

    activity = idle();
    await dreaming.tick();
    expect(model.prompts).toHaveLength(1);
    expect(model.prompts[0]).toContain("summary a");
    expect(model.maxTokens).toEqual([undefined]); // no ceiling of Picky's own
    const after = await dreaming.snapshot();
    expect(after.pendingCompactions).toBe(0);

    compactions.push(compaction("b", "2026-10-18T02:30:00.000Z"));
    now = new Date(NOW.getTime() + RUN_INTERVAL_MS - 60_000);
    activity = idle();
    await dreaming.tick(); // queued, but within the interval
    expect(model.prompts).toHaveLength(1);
    now = new Date(NOW.getTime() + RUN_INTERVAL_MS + 60_000);
    activity = idle();
    await dreaming.tick();
    expect(model.prompts).toHaveLength(2);
    expect(model.prompts[1]).toContain("summary b");
    expect(model.prompts[1]).not.toContain("summary a"); // already cleaned up after
  });

  it("reviews a project with the user memories above it, and the main conversation with user memories only", async () => {
    await memory.save(draft("공통 규칙", "모든 곳에서"));
    await memory.save(draft("사이트 규칙", "사이트에서만", { scope: "project", projectId: "github-com-x-site" }));
    await memory.save(draft("앱 규칙", "앱에서만", { scope: "project", projectId: "github-com-x-app" }));
    compactions = [compaction("main", "2026-10-18T01:00:00.000Z"), compaction("site", "2026-10-18T02:00:00.000Z", "/work/site")];
    const model = new FakeModel(() => "{\"changes\": []}");
    const dreaming = service(model);

    await dreaming.tick();

    expect(model.prompts).toHaveLength(2);
    const [userPass, sitePass] = model.prompts;
    expect(userPass).toContain("공통 규칙");
    expect(userPass).not.toContain("사이트 규칙");
    expect(userPass).toContain("summary main");
    expect(sitePass).toContain("공통 규칙");
    expect(sitePass).toContain("사이트 규칙");
    expect(sitePass).not.toContain("앱 규칙");
    expect(sitePass).toContain("summary site");
    expect(sitePass).not.toContain("summary main");
  });

  it("keeps the later pass's change when two passes change the same user memory", async () => {
    const shared = await memory.save(draft("배포 규칙", "금요일엔 배포하지 않는다"));
    compactions = [compaction("app", "2026-10-18T01:00:00.000Z", "/work/app"), compaction("site", "2026-10-18T02:00:00.000Z", "/work/site")];
    const rewrite = (content: string, title: string) => JSON.stringify({ changes: [
      { kind: "update", principle: "stale", removeIds: [shared.memoryId], memory: draft("배포 규칙", content), title, reason: "", evidence: "" },
    ] });
    const model = new FakeModel((_entries, prompt) => (prompt.includes("summary app") ? rewrite("목요일 오후부터 배포 금지", "앱에서 바뀐 규칙") : rewrite("금요일 배포 허용", "사이트에서 바뀐 규칙")));
    const dreaming = service(model);

    await dreaming.tick();

    expect((await dreaming.snapshot()).proposal?.changes.map((change) => change.title)).toEqual(["사이트에서 바뀐 규칙"]);
  });

  it("splits a pass cut off at the output limit, and keeps a failed pass's compactions queued without blocking others", async () => {
    await memory.save(draft("규칙", "내용"));
    compactions = [
      compaction("s1", "2026-10-18T01:00:00.000Z", "/work/site"),
      compaction("s2", "2026-10-18T01:10:00.000Z", "/work/site"),
      compaction("app", "2026-10-18T02:00:00.000Z", "/work/app"),
    ];
    const tooLong = Object.assign(new Error("The model x reached its 128000-token output limit before finishing."), { name: "OutputLimitError" });
    const model = new FakeModel((_entries, prompt) => {
      if (prompt.includes("summary s1") && prompt.includes("summary s2")) throw tooLong;
      if (prompt.includes("summary app")) throw new Error("provider overloaded");
      return "{\"changes\": []}";
    });
    const dreaming = service(model);

    await dreaming.tick();

    // site: one call over both summaries, then one per half. app: one failed call.
    expect(model.prompts).toHaveLength(4);
    const state = await dreaming.snapshot();
    expect(state.lastRun).toMatchObject({ outcome: "noChanges", errorMessage: "provider overloaded" });
    expect(state.pendingCompactions).toBe(1);
  });

  it("pauses automatic cleanup after repeated failures until a manual run succeeds", async () => {
    await memory.save(draft("규칙", "내용"));
    compactions = [compaction("a", "2026-10-18T01:00:00.000Z")];
    let failing = true;
    const model = new FakeModel(() => { if (failing) throw new Error("offline"); return "{\"changes\": []}"; });
    const dreaming = service(model);

    for (let attempt = 0; attempt < MAX_CONSECUTIVE_FAILURES; attempt += 1) {
      now = new Date(NOW.getTime() + attempt * 2 * 24 * 60 * 60_000);
      activity = idle();
      await dreaming.tick();
    }
    now = new Date(now.getTime() + 23 * 60 * 60_000); // the daily retry is in dreaming-deadline.test.ts
    activity = idle();
    await dreaming.tick();
    expect(model.prompts).toHaveLength(MAX_CONSECUTIVE_FAILURES);
    expect(await dreaming.snapshot()).toMatchObject({ paused: true, pendingCompactions: 1 });

    failing = false;
    await dreaming.runNow();
    expect(await settled(dreaming)).toMatchObject({ paused: false, pendingCompactions: 0 });
  });

  it("lets a pass read the project's checkout and the Pi folder, and drops an addition it proposed without searching", async () => {
    const pi = path.join(root, "pi-agent");
    const site = path.join(root, "site");
    await fs.mkdir(pi, { recursive: true });
    await fs.mkdir(site, { recursive: true });
    await fs.writeFile(path.join(pi, "AGENTS.md"), "항상 한국어로 답한다\n");
    await fs.writeFile(path.join(site, "AGENTS.md"), "배포는 금요일 금지\n");
    PROJECTS[site] = "github-com-x-site";
    globalDocs = [pi];
    compactions = [compaction("main", "2026-10-18T01:00:00.000Z"), compaction("site", "2026-10-18T02:00:00.000Z", site)];
    const add = (title: string, projectId: string | null) => JSON.stringify({ changes: [
      { kind: "add", principle: "new", removeIds: [], memory: draft(title, title, projectId ? { scope: "project", projectId } : {}), title, reason: "", evidence: "" },
    ] });
    const searches: string[] = [];
    const model = new FakeModel(async (_entries, prompt, helpers) => {
      if (prompt.includes("summary main")) return add("검색 없이 추가", null); // never searched
      searches.push(await helpers.find((helper) => helper.name === "docs_search")!.execute({ pattern: "금요일|한국어" }, undefined));
      return add("검색 후 추가", "github-com-x-site");
    });
    const dreaming = service(model);

    await dreaming.tick();

    expect(model.helperNames[1]).toEqual(["docs_search", "docs_read", "docs_list"]);
    expect(searches[0]).toContain(`${await fs.realpath(site)}/AGENTS.md:1: 배포는 금요일 금지`);
    expect(searches[0]).toContain(`${await fs.realpath(pi)}/AGENTS.md:1: 항상 한국어로 답한다`);
    expect((await dreaming.snapshot()).proposal?.changes.map((change) => change.title)).toEqual(["검색 후 추가"]);
    delete PROJECTS[site];
  });

  it("queues only the newest compactions", async () => {
    compactions = Array.from({ length: MAX_PENDING_COMPACTIONS + 3 }, (_, index) => compaction(`c${index}`, new Date(NOW.getTime() - (20 - index) * 60_000).toISOString()));
    const model = new FakeModel(() => "{\"changes\": []}");
    activity = { lastActivityAt: now.getTime(), anyRunning: false };
    const dreaming = service(model);

    await dreaming.tick();

    // A full queue is read at once, although a conversation was active just now.
    expect(model.prompts).toHaveLength(1);
    expect(model.prompts[0]).toContain("summary c3\n");
    expect(model.prompts[0]).not.toContain("summary c2\n");
  });
});

describe("compactionsIn", () => {
  it("collects Pickle compaction summaries and the main conversation's, oldest first, with secrets masked", () => {
    const sessions = [{
      id: "s1", title: "배포", cwd: "/work/site", status: "completed", createdAt: "2026-10-18T00:00:00.000Z", updatedAt: "2026-10-18T02:00:00.000Z",
      messages: [
        { id: "m1", kind: "user_text", createdAt: "2026-10-18T00:10:00.000Z", text: "hi" },
        { id: "m2", kind: "system", createdAt: "2026-10-18T02:00:00.000Z", compaction: { tokensBefore: 1, summary: `토큰 ${GITHUB_TOKEN} 사용` } },
      ],
    }] as unknown as PickyAgentSession[];

    const records = compactionsIn(sessions, { compactSummary: "메인 요약", lastRolloverAt: "2026-10-18T01:00:00.000Z" });

    expect(records.map((record) => [record.id, record.cwd])).toEqual([["main:2026-10-18T01:00:00.000Z", undefined], ["s1:m2", "/work/site"]]);
    expect(records[1]?.summary).toBe("토큰 [redacted] 사용");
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
