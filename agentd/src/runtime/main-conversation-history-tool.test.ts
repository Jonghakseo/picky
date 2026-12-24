import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildMainAgentBootstrapPair, buildMainAgentPrompt } from "../prompt-builder.js";
import type { PickyContextPacket } from "../protocol.js";
import { createMainConversationHistoryTool, localMessageTime, searchMainConversationHistory } from "./main-conversation-history-tool.js";

let root: string;
let clock: number;

function line(role: "user" | "assistant", text: string): string {
  clock += 60_000;
  return JSON.stringify({ type: "message", id: `m${clock}`, timestamp: new Date(clock).toISOString(), message: { role, content: [{ type: "text", text }] } });
}

function pickyTurn(words: string): string {
  const packet = {
    id: "context", source: "text", capturedAt: new Date(clock).toISOString(), transcript: words, cwd: "/tmp",
    browser: { title: "Cloudflare", url: "https://dash.cloudflare.com" }, screenshots: [], inkMarks: [], warnings: [],
  } as unknown as PickyContextPacket;
  return buildMainAgentPrompt(packet).text;
}

/** A main session file: Picky's bootstrap, then the given user/assistant exchanges. */
async function writeMainSession(name: string, exchanges: Array<[string, string]>): Promise<void> {
  const pair = buildMainAgentBootstrapPair();
  const lines = [JSON.stringify({ type: "session", version: 3, id: name, cwd: "/tmp" }), line("user", pair.user), line("assistant", pair.assistant)];
  for (const [question, answer] of exchanges) lines.push(line("user", pickyTurn(question)), line("assistant", answer));
  await fs.writeFile(path.join(root, name), lines.join("\n") + "\n", "utf8");
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "picky-main-history-"));
  clock = Date.UTC(2026, 10, 1, 0, 0);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const originalTimeZone = process.env.TZ;
afterEach(() => {
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
});

describe("localMessageTime", () => {
  it("shows a stored UTC time as the Mac's local time with its offset", () => {
    process.env.TZ = "Asia/Seoul";
    expect(localMessageTime("2026-11-03T05:25:38.631Z")).toBe("2026-11-03 14:25 +09:00");
    process.env.TZ = "America/New_York";
    expect(localMessageTime("2026-11-03T05:25:38.631Z")).toBe("2026-11-03 00:25 -05:00");
  });
});

describe("conversation_history", () => {
  it("finds what the user asked in an earlier main session, without Pickle sessions or captured context", async () => {
    // The local date below is the stored UTC one only in a zone that is not behind UTC.
    process.env.TZ = "Asia/Seoul";
    await writeMainSession("2026-11-01T00-00-00-000Z_a.jsonl", [["totp가 뭐의 약자야?", "Time-based One-Time Password예요."]]);
    await fs.writeFile(path.join(root, "2026-11-02T00-00-00-000Z_pickle.jsonl"), [line("user", "# Picky Pickle task\n\ntotp 설정 화면 고쳐줘"), line("assistant", "totp 화면을 고쳤어요.")].join("\n"), "utf8");
    await writeMainSession("2026-11-03T00-00-00-000Z_b.jsonl", [["시트 만들어줘", "만들었어요."]]);

    const tool = createMainConversationHistoryTool({ currentSessionFile: () => path.join(root, "2026-11-03T00-00-00-000Z_b.jsonl") });
    const result = await tool.execute("call", { query: "TOTP" }, undefined, undefined, undefined as never);
    const text = result.content.map((part) => ("text" in part ? part.text : "")).join("\n");

    expect(text).toContain("user: totp가 뭐의 약자야?");
    // Shown in the Mac's local time, while paging still takes the stored ISO time.
    expect(text).toMatch(/\[2026-11-01 \d{2}:\d{2} [+-]\d{2}:\d{2}\] user: totp/);
    expect(text).toMatch(/before="2026-11-01T\d{2}:\d{2}:00\.000Z"/);
    expect(text).toContain("assistant: Time-based One-Time Password예요.");
    expect(text).not.toContain("화면을 고쳤어요");
    expect(text).not.toContain("dash.cloudflare.com");
    expect(text).not.toContain("bootstrap");
  });

  it("returns the newest matches first and pages further back from the oldest one shown", async () => {
    await writeMainSession("2026-11-01T00-00-00-000Z_a.jsonl", [["회의 1", "네"], ["회의 2", "네"]]);
    await writeMainSession("2026-11-02T00-00-00-000Z_b.jsonl", [["회의 3", "네"], ["회의 4", "네"]]);

    const first = await searchMainConversationHistory(root, { query: "회의", limit: 3 });
    const asked = (messages: typeof first) => messages.filter((message) => message.role === "user").map((message) => message.text);
    expect(asked(first)).toEqual(["회의 4", "회의 3", "회의 2"]);

    const next = await searchMainConversationHistory(root, { query: "회의", limit: 3, before: first.at(-1)!.at });
    expect(asked(next)).toEqual(["회의 1"]);
  });
});
