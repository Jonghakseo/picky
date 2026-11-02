import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { summarizeArchivedSession } from "../../runtime/vcc/archive-summary.js";
import { MemoryFileStore } from "../memory/memory-store.js";
import { ARCHIVE_SETTLE_MS, type ArchivedPickle } from "./archive-sources.js";
import { MAX_PENDING_ARCHIVES } from "./cleanup-plan.js";
import type { CompactionRecord } from "./compaction-sources.js";
import { IDLE_MS, MemoryDreamingService, RUN_INTERVAL_MS } from "./dreaming-service.js";
import { MemoryDreamingStore } from "./dreaming-store.js";

const NOW = Date.parse("2026-11-02T00:00:00.000Z");
const MINUTE = 60_000;

let root: string;
let now: number;
let pickles: ArchivedPickle[];
let compactions: CompactionRecord[];
let projects: Record<string, string>;
let prompts: string[];
/** Per session, the turns written so far; a session file is rewritten whole, as Pi appends. */
const conversations = new Map<string, object[]>();

function service(): MemoryDreamingService {
  return new MemoryDreamingService({
    memory: new MemoryFileStore({ baseDir: () => path.join(root, "memory") }),
    store: new MemoryDreamingStore(path.join(root, "state")),
    completer: { complete: async (input) => { prompts.push(input.prompt); return "{\"changes\": []}"; } },
    compactions: {
      compactions: async () => compactions,
      workingFolders: async () => [],
      activity: async () => ({ lastActivityAt: now - IDLE_MS - MINUTE, anyRunning: false }),
    },
    archives: { pickles: async () => pickles, summarize: summarizeArchivedSession },
    projectIdOf: async (cwd) => projects[cwd] ?? "local-0000",
    repositoryRootOf: async (cwd) => cwd,
    isMemoryLayerInstalled: () => true,
    now: () => new Date(now),
    logger: () => {},
  });
}

/** Appends user/assistant turns to the Pickle's Pi session file and returns its path. */
async function talk(sessionId: string, userTexts: string[]): Promise<string> {
  const entries = conversations.get(sessionId) ?? [];
  for (const text of userTexts) {
    const parentId = (entries.at(-1) as { id?: string } | undefined)?.id ?? null;
    const timestamp = new Date(now).toISOString();
    const userId = `${sessionId}-${entries.length + 1}`;
    const assistantId = `${sessionId}-${entries.length + 2}`;
    entries.push(
      { type: "message", id: userId, parentId, timestamp, message: { role: "user", content: [{ type: "text", text }], timestamp: now } },
      { type: "message", id: assistantId, parentId: userId, timestamp, message: { role: "assistant", content: [{ type: "text", text: `처리했어요: ${text}` }], provider: "test", model: "test", stopReason: "stop", timestamp: now } },
    );
  }
  conversations.set(sessionId, entries);
  const file = path.join(root, `${sessionId}.jsonl`);
  const header = { type: "session", version: 3, id: sessionId, timestamp: new Date(NOW).toISOString(), cwd: root };
  await fs.writeFile(file, [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return file;
}

async function archive(sessionId: string, userTexts: string[], cwd?: string): Promise<void> {
  const sessionFile = await talk(sessionId, userTexts);
  pickles = [...pickles.filter((pickle) => pickle.id !== sessionId), { id: sessionId, title: `Pickle ${sessionId}`, ...(cwd ? { cwd } : {}), archivedAt: new Date(now).toISOString(), sessionFile }];
}

function reopen(sessionId: string): void {
  pickles = pickles.map((pickle) => (pickle.id === sessionId ? { ...pickle, archivedAt: undefined } : pickle));
}

async function tickAt(time: number, dreaming: MemoryDreamingService): Promise<void> {
  now = time;
  await dreaming.tick();
}

const TWO_TURNS = ["앞으로 PR 설명은 한국어로 써줘", "테스트는 vitest로 돌려줘"];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "picky-dreaming-archives-"));
  now = NOW;
  pickles = [];
  compactions = [];
  projects = {};
  prompts = [];
  conversations.clear();
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("memory cleanup from archived Pickles", () => {
  it("reads an archived Pickle once, six hours after archiving, without touching its session file", async () => {
    const dreaming = service();
    await tickAt(NOW, dreaming); // cleanup starts reading archives from here
    now = NOW + MINUTE;
    await archive("p1", [...TWO_TURNS, "배포 전에 MARK_ARCHIVED 확인해줘"]);
    const before = await fs.readFile(path.join(root, "p1.jsonl"));

    await tickAt(NOW + ARCHIVE_SETTLE_MS - MINUTE, dreaming);
    expect(prompts).toHaveLength(0);
    expect((await dreaming.snapshot()).pendingCompactions).toBe(0);

    await tickAt(NOW + ARCHIVE_SETTLE_MS + 2 * MINUTE, dreaming);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Pickle p1");
    expect(prompts[0]).toContain("archived conversation");
    expect(prompts[0]).toContain("MARK_ARCHIVED");
    expect(await fs.readFile(path.join(root, "p1.jsonl"))).toEqual(before);

    await tickAt(NOW + ARCHIVE_SETTLE_MS + RUN_INTERVAL_MS + 3 * MINUTE, dreaming);
    expect(prompts).toHaveLength(1); // the same archive is not read again
  });

  it("skips Pickles archived before cleanup first looked, and those archived while it was off", async () => {
    now = NOW - 60 * MINUTE;
    await archive("before", [...TWO_TURNS, "MARK_BEFORE"]);
    const dreaming = service();
    await tickAt(NOW, dreaming);

    now = NOW + MINUTE;
    await dreaming.setEnabled(false);
    await archive("off", [...TWO_TURNS, "MARK_OFF"]);
    now = NOW + 2 * MINUTE;
    await dreaming.setEnabled(true);
    now = NOW + 3 * MINUTE;
    await archive("on", [...TWO_TURNS, "MARK_ON"]);

    await tickAt(NOW + ARCHIVE_SETTLE_MS + 10 * MINUTE, dreaming);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("MARK_ON");
    expect(prompts[0]).not.toContain("MARK_BEFORE");
    expect(prompts[0]).not.toContain("MARK_OFF");
  });

  it("reads only the turns added after a reopened Pickle is archived again", async () => {
    const dreaming = service();
    await tickAt(NOW, dreaming);
    await archive("p1", [...TWO_TURNS, "MARK_FIRST"]);
    await tickAt(NOW + ARCHIVE_SETTLE_MS + MINUTE, dreaming);
    expect(prompts[0]).toContain("MARK_FIRST");

    reopen("p1");
    now = NOW + ARCHIVE_SETTLE_MS + 30 * MINUTE;
    await archive("p1", ["이어서 MARK_SECOND 정리해줘", "끝으로 문서도 고쳐줘"]);
    await tickAt(now + RUN_INTERVAL_MS + MINUTE, dreaming);

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("MARK_SECOND");
    expect(prompts[1]).not.toContain("MARK_FIRST");
  });

  it("leaves a range too short to compact, then reads it with the conversation that continues it", async () => {
    const dreaming = service();
    await tickAt(NOW, dreaming);
    await archive("p1", ["짧게 MARK_SHORT 물어볼게"]);
    await tickAt(NOW + ARCHIVE_SETTLE_MS + MINUTE, dreaming);
    expect(prompts).toHaveLength(0);

    reopen("p1");
    now = NOW + ARCHIVE_SETTLE_MS + 30 * MINUTE;
    await archive("p1", ["이어서 MARK_MORE 해줘"]);
    await tickAt(now + ARCHIVE_SETTLE_MS + MINUTE, dreaming);

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("MARK_SHORT");
    expect(prompts[0]).toContain("MARK_MORE");
  });

  it("keeps compactions queued when archives overflow their own queue", async () => {
    const dreaming = service();
    await tickAt(NOW, dreaming);
    for (let index = 0; index <= MAX_PENDING_ARCHIVES; index += 1) {
      now = NOW + index * MINUTE;
      await archive(`p${index}`, [...TWO_TURNS, `MARK_ARCHIVE_${index}_END`]);
    }
    compactions = [{ id: "c1:m", sessionTitle: "Pickle c1", at: new Date(NOW).toISOString(), summary: "MARK_COMPACTION" }];

    await tickAt(NOW + ARCHIVE_SETTLE_MS + 30 * MINUTE, dreaming);

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("MARK_COMPACTION");
    expect(prompts[0]).not.toContain("MARK_ARCHIVE_0_END"); // the oldest archive gave way to newer ones
    for (let index = 1; index <= MAX_PENDING_ARCHIVES; index += 1) expect(prompts[0]).toContain(`MARK_ARCHIVE_${index}_END`);
  });

  it("keeps the project of a worktree deleted after archiving", async () => {
    const worktree = path.join(root, "worktree");
    await fs.mkdir(worktree);
    projects[worktree] = "github-com-x-site";
    const dreaming = service();
    await tickAt(NOW, dreaming);
    await archive("p1", [...TWO_TURNS, "MARK_PROJECT"], worktree);
    await tickAt(NOW + 10 * MINUTE, dreaming); // seen while the folder exists

    await fs.rm(worktree, { recursive: true });
    await tickAt(NOW + ARCHIVE_SETTLE_MS + MINUTE, dreaming);

    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("the project `github-com-x-site`");
    expect(prompts[0]).toContain("MARK_PROJECT");
  });
});
