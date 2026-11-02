import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { summarizeArchivedSession } from "./archive-summary.js";

let root: string;
let clock: number;

function at(): string {
  clock += 60_000;
  return new Date(clock).toISOString();
}

function message(id: string, parentId: string | null, role: "user" | "assistant", text: string): object {
  const timestamp = at();
  return {
    type: "message", id, parentId, timestamp,
    message: role === "user"
      ? { role, content: [{ type: "text", text }], timestamp: Date.parse(timestamp) }
      : { role, content: [{ type: "text", text }], provider: "test", model: "test", stopReason: "stop", timestamp: Date.parse(timestamp) },
  };
}

/** A conversation of alternating user and assistant turns chained from `parentId`, ids `${prefix}1`... */
function chat(prefix: string, parentId: string | null, userTexts: string[]): object[] {
  const entries: object[] = [];
  let parent = parentId;
  userTexts.forEach((text, index) => {
    const userId = `${prefix}${index * 2 + 1}`;
    const assistantId = `${prefix}${index * 2 + 2}`;
    entries.push(message(userId, parent, "user", text), message(assistantId, userId, "assistant", `확인했어요 (${text})`));
    parent = assistantId;
  });
  return entries;
}

async function writeSession(entries: object[]): Promise<string> {
  const file = path.join(root, "session.jsonl");
  const header = { type: "session", version: 3, id: "s1", timestamp: new Date(clock).toISOString(), cwd: root };
  await fs.writeFile(file, [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return file;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "picky-vcc-archive-"));
  clock = Date.parse("2026-11-02T00:00:00.000Z");
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("summarizeArchivedSession", () => {
  it("summarizes a conversation that never compacted and leaves the session file untouched", async () => {
    const entries = chat("m", null, ["앞으로 커밋 메시지는 영어로 써줘 MARK_PREF", "로그인 버그를 수정해줘 MARK_TASK"]);
    const file = await writeSession(entries);
    const before = await fs.readFile(file);

    const result = await summarizeArchivedSession(file, undefined);

    expect(result).toMatchObject({ kind: "summary", lastEntryId: "m4" });
    if (result.kind !== "summary") throw new Error("expected a summary");
    expect(result.summary).toContain("MARK_PREF");
    expect(result.summary).toContain("MARK_TASK");
    expect(result.summary).not.toMatch(/session_recall|pi-vcc-ko-recall/); // cleanup cannot expand recall refs
    expect(await fs.readFile(file)).toEqual(before);
  });

  it("starts after the last compaction's kept entry, without the earlier summary or turns", async () => {
    const early = chat("a", null, ["첫 번째 요청 MARK_OLD", "두 번째 요청 MARK_KEPT"]);
    const compaction = { type: "compaction", id: "c1", parentId: "a4", timestamp: at(), summary: "이전 요약 MARK_SUMMARY", firstKeptEntryId: "a3", tokensBefore: 1000 };
    const late = chat("b", "c1", ["세 번째 요청 MARK_NEW"]);
    const file = await writeSession([...early, compaction, ...late]);

    const result = await summarizeArchivedSession(file, undefined);

    if (result.kind !== "summary") throw new Error(`expected a summary, got ${result.kind}`);
    expect(result.summary).toContain("MARK_KEPT");
    expect(result.summary).toContain("MARK_NEW");
    expect(result.summary).not.toContain("MARK_OLD");
    expect(result.summary).not.toContain("MARK_SUMMARY");
  });

  it("reads only after the entry already summarized, and ignores that cursor once it is off the current branch", async () => {
    const first = chat("a", null, ["처음 작업 MARK_FIRST"]);
    const second = chat("b", "a2", ["이어진 작업 MARK_SECOND", "마무리 MARK_THIRD"]);
    const file = await writeSession([...first, ...second]);

    const after = await summarizeArchivedSession(file, "a2");
    if (after.kind !== "summary") throw new Error(`expected a summary, got ${after.kind}`);
    expect(after.summary).toContain("MARK_SECOND");
    expect(after.summary).not.toContain("MARK_FIRST");

    const offBranch = await summarizeArchivedSession(file, "gone");
    if (offBranch.kind !== "summary") throw new Error(`expected a summary, got ${offBranch.kind}`);
    expect(offBranch.summary).toContain("MARK_FIRST");
  });

  it("follows the branch the conversation ended on, not one the user left", async () => {
    const trunk = chat("a", null, ["공통 시작 MARK_TRUNK"]);
    const abandoned = chat("x", "a2", ["버린 시도 MARK_ABANDONED"]);
    const kept = chat("y", "a2", ["다시 한 시도 MARK_CURRENT"]);
    const file = await writeSession([...trunk, ...abandoned, ...kept]);

    const result = await summarizeArchivedSession(file, undefined);

    if (result.kind !== "summary") throw new Error(`expected a summary, got ${result.kind}`);
    expect(result.summary).toContain("MARK_CURRENT");
    expect(result.summary).not.toContain("MARK_ABANDONED");
  });

  it("refuses a range vcc would refuse to compact", async () => {
    const file = await writeSession(chat("m", null, ["짧은 질문"]));

    expect(await summarizeArchivedSession(file, undefined)).toEqual({ kind: "tooShort", lastEntryId: "m2" });
    expect(await summarizeArchivedSession(path.join(root, "missing.jsonl"), undefined)).toMatchObject({ kind: "unreadable" });
  });
});
