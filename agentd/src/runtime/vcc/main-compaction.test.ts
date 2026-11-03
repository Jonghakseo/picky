import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildMainAgentRolloverSummary } from "../../domain/main-agent-policy.js";
import { MAIN_CONVERSATION_HISTORY_TOOL } from "../../domain/main-conversation-text.js";
import { buildMainAgentBootstrapPair, buildMainAgentPrompt } from "../../prompt-builder.js";
import type { PickyContextPacket } from "../../protocol.js";
import { mainCompactionResult, summarizeMainSessionFile } from "./main-compaction.js";

type Entry = Record<string, unknown> & { id: string; type: string };

let clock: number;
let nextId: number;
let entries: Entry[];

function append(fields: Record<string, unknown>): Entry {
  clock += 60_000;
  const entry = { id: `e${nextId++}`, parentId: entries.at(-1)?.id ?? null, timestamp: new Date(clock).toISOString(), ...fields } as unknown as Entry;
  entries.push(entry);
  return entry;
}

function userMessage(text: string): Entry {
  return append({ type: "message", message: { role: "user", content: [{ type: "text", text }], timestamp: clock } });
}

function assistantMessage(text: string): Entry {
  return append({ type: "message", message: { role: "assistant", content: [{ type: "text", text }], provider: "test", model: "test", stopReason: "stop", timestamp: clock } });
}

/** A main turn exactly as Picky sends it: the user's words wrapped in captured desktop context. */
function turn(words: string, reply: string): Entry {
  const packet: PickyContextPacket = {
    id: `context-${nextId}`,
    source: "text",
    capturedAt: "2026-11-03T05:25:00.000Z",
    transcript: words,
    cwd: "/tmp/project",
    activeApp: { name: "Google Chrome" },
    browser: { title: "계정 API 토큰 | Cloudflare", url: "https://dash.cloudflare.com/api-tokens" },
    screenshots: [],
    inkMarks: [],
    warnings: [],
  } as PickyContextPacket;
  const user = userMessage(buildMainAgentPrompt(packet).text);
  assistantMessage(reply);
  return user;
}

function bootstrap(memo?: string): void {
  const pair = buildMainAgentBootstrapPair(memo ? { compactSummary: memo } : {});
  userMessage(pair.user);
  assistantMessage(pair.assistant);
}

function compactionEvent(overrides: Partial<SessionBeforeCompactEvent> = {}): SessionBeforeCompactEvent {
  return {
    type: "session_before_compact",
    preparation: { firstKeptEntryId: "", messagesToSummarize: [], turnPrefixMessages: [], isSplitTurn: false, tokensBefore: 120_000, fileOps: { read: new Set(), written: new Set(), edited: new Set() }, settings: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 } },
    branchEntries: entries as unknown as SessionBeforeCompactEvent["branchEntries"],
    reason: "threshold",
    willRetry: false,
    signal: new AbortController().signal,
    ...overrides,
  } as SessionBeforeCompactEvent;
}

beforeEach(() => {
  clock = Date.UTC(2026, 10, 3, 5, 0);
  nextId = 1;
  entries = [];
});

describe("main compaction", () => {
  it("summarizes what the user asked without the captured screen context or the bootstrap", () => {
    bootstrap();
    turn("totp가 뭐의 약자야?", "TOTP는 Time-based One-Time Password의 약자예요.");
    // Long later work pushes the short question out of the raw tail and into the summary.
    turn("이거 구글 시트로 만들어줘", `시트를 만들었어요. ${"작업 기록 ".repeat(5_000)}`);
    const last = turn("확인일 컬럼 제거", `확인일 열을 지웠어요. ${"작업 기록 ".repeat(5_000)}`);

    const result = mainCompactionResult(compactionEvent(), "/tmp/project");
    const summary = result?.compaction?.summary ?? "";

    expect(summary).toContain("totp가 뭐의 약자야?");
    expect(summary).toContain("Time-based One-Time Password");
    expect(summary).not.toContain("Browser URL");
    expect(summary).not.toContain("dash.cloudflare.com");
    expect(summary).not.toContain("bootstrap notice");
    expect(summary).toContain(MAIN_CONVERSATION_HISTORY_TOOL);
    // The latest turn stays as raw context after the summary.
    expect(result?.compaction?.firstKeptEntryId).toBe(last.id);
    expect(result?.compaction?.details).toMatchObject({ compactor: "pi-vcc-ko", producer: "picky-main" });
  });

  it("carries the previous session's conversation summary into the first compaction of a new session", () => {
    bootstrap(buildMainAgentRolloverSummary("restart", { messages: [] }, [], "[user]\n6월 30일에 알리에서 ESP32-S3 보드를 샀다고 말함"));
    turn("오늘 일정 알려줘", "두 건이 있어요.");
    turn("첫 번째 일정 자세히", "10시 회의예요.");
    turn("두 번째는?", "3시 리뷰예요.");

    const summary = mainCompactionResult(compactionEvent(), "/tmp/project")?.compaction?.summary ?? "";

    expect(summary).toContain("ESP32-S3 보드를 샀다고 말함");
    expect(summary).toContain("오늘 일정 알려줘");
  });

  it("leaves an overflow it cannot summarize to Pi's own compaction, and cancels anything else", () => {
    bootstrap();

    expect(mainCompactionResult(compactionEvent({ reason: "overflow", willRetry: true }), "/tmp/project")).toBeUndefined();
    expect(mainCompactionResult(compactionEvent(), "/tmp/project")).toEqual({ cancel: true });
  });
});

describe("summarizeMainSessionFile", () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "picky-main-compaction-"));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function writeSession(): Promise<string> {
    const file = path.join(root, "main.jsonl");
    const header = { type: "session", version: 3, id: "s1", timestamp: new Date(Date.UTC(2026, 10, 3, 5, 0)).toISOString(), cwd: root };
    await fs.writeFile(file, [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n", "utf8");
    return file;
  }

  it("merges what was said after the last compaction into that compaction's summary", async () => {
    bootstrap();
    turn("예전 질문", "예전 답");
    const kept = turn("ESP32 보드 산 기록 찾아줘", "6월 30일에 샀다고 하셨어요.");
    append({ type: "compaction", summary: "[user]\n6월 30일에 ESP32 보드를 샀다는 기록을 찾음", firstKeptEntryId: kept.id, tokensBefore: 100_000 });
    turn("totp가 뭐의 약자야?", "Time-based One-Time Password예요.");
    turn("이거 구글 시트로 만들어줘", "시트를 만들었어요.");

    const summary = await summarizeMainSessionFile(await writeSession());

    expect(summary).toContain("ESP32 보드를 샀다는 기록을 찾음");
    expect(summary).toContain("totp가 뭐의 약자야?");
    expect(summary).toContain("구글 시트로 만들어줘");
    expect(summary).not.toContain("Browser URL");
  });

  it("returns nothing for a file it cannot read", async () => {
    expect(await summarizeMainSessionFile(path.join(root, "missing.jsonl"))).toBeUndefined();
  });
});
