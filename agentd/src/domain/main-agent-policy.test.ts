import { describe, expect, it } from "vitest";
import { buildMainAgentRolloverSummary } from "./main-agent-policy.js";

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
