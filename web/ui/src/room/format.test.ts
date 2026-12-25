import { describe, expect, it } from "vitest";

import { dateDividerTitle, showsLeadingDivider } from "./format";

describe("the words of a divider", () => {
  // parity: P01-206
  it("call the day before yesterday's also when the clocks changed that night", () => {
    const zone = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      // November 2, 2025 had 25 hours there, March 8, 2026 had 23.
      for (const now of [new Date(2025, 10, 3, 9), new Date(2026, 2, 9, 9)]) {
        const at = (daysAgo: number): string => dateDividerTitle(new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, 12).getTime(), now.getTime(), "en");
        expect([at(0), at(1)]).toEqual(["hud.conversation.dateDivider.today", "hud.conversation.dateDivider.yesterday"]);
        expect(at(2)).toMatch(/^(Sat, November 1|Sat, March 7)$/);
      }
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe("divider above the first message", () => {
  const morning = new Date(2026, 10, 9, 9, 0).getTime();
  const evening = new Date(2026, 10, 9, 21, 30).getTime();
  const nextDay = new Date(2026, 10, 10, 8, 0).getTime();

  it("is left out of a conversation that stays within one day", () => {
    expect(showsLeadingDivider(morning, evening, false)).toBe(false);
  });

  it("shows when the conversation spans days, or when the top marker row is there", () => {
    expect(showsLeadingDivider(morning, nextDay, false)).toBe(true);
    expect(showsLeadingDivider(morning, evening, true)).toBe(true);
  });
});
