import { describe, expect, it } from "vitest";
import { buildMainAgentRolloverSummary, memoConversationSummary } from "./main-agent-policy.js";

describe("buildMainAgentRolloverSummary", () => {
  it("labels speakers by role so a carried-over memo never fixes an old agent name", () => {
    const summary = buildMainAgentRolloverSummary("turn-limit:40", {
      messages: [
        { role: "user", text: "오늘 일정 알려줘", createdAt: "2026-10-15T00:00:00.000Z" },
        { role: "assistant", text: "두 건이 있어요.", createdAt: "2026-10-15T00:00:05.000Z" },
      ],
    }, []);

    expect(summary).toContain("- User: 오늘 일정 알려줘");
    expect(summary).toContain("- Assistant: 두 건이 있어요.");
    expect(summary).not.toMatch(/- Picky:/);
  });
});

describe("main rollover memo", () => {
  const messages = (count: number) => Array.from({ length: count }, (_, index) => ({
    role: index % 2 === 0 ? "user" as const : "assistant" as const,
    text: `메시지 ${index}`,
    createdAt: new Date(Date.UTC(2026, 10, 3, 0, index)).toISOString(),
  }));

  it("keeps one conversation summary across repeated rollovers instead of nesting earlier memos", () => {
    let memo = buildMainAgentRolloverSummary("restart", { messages: messages(4) }, [], "TOTP 문답이 있었음");
    for (let rollover = 0; rollover < 5; rollover += 1) {
      memo = buildMainAgentRolloverSummary(`turn-limit:${20 + rollover}`, { messages: messages(4), compactSummary: memo }, []);
    }

    expect(memo.match(/Rollover reason:/g)).toHaveLength(1);
    expect(memoConversationSummary(memo)).toBe("TOTP 문답이 있었음");
  });

  it("lists more than the last 16 messages when they are short, newest kept when the budget runs out", () => {
    const short = buildMainAgentRolloverSummary("restart", { messages: messages(30) }, []);
    expect(short).toContain("메시지 0");
    expect(short).toContain("메시지 29");

    const long = buildMainAgentRolloverSummary("restart", {
      messages: messages(30).map((message) => ({ ...message, text: `${message.text} ${"가".repeat(400)}` })),
    }, []);
    expect(long).toContain("메시지 29");
    expect(long).not.toContain("메시지 0 ");
  });
});
