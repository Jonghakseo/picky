import { describe, expect, it } from "vitest";

import { showsLeadingDivider } from "./format";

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
