import { describe, expect, it } from "vitest";
import { capturedText } from "./captured";

describe("when a screen was captured", () => {
  const now = new Date(2026, 11, 25, 9, 0).getTime();
  const said = (day: number, locale: "ko" | "en"): string => capturedText(new Date(2026, 11, day, 15, 12).toISOString(), now, locale)!.replaceAll("\u202f", " ");

  // parity: P01-195
  it("is worded as the Mac's formatter does it", () => {
    // What `DateFormatter` answered on December 25, 2026.
    expect([25, 24, 23, 22, 26, 27].map((day) => said(day, "en"))).toEqual(["Today at 3:12 PM", "Yesterday at 3:12 PM", "Dec 23, 2026 at 3:12 PM", "Dec 22, 2026 at 3:12 PM", "Tomorrow at 3:12 PM", "Dec 27, 2026 at 3:12 PM"]);
    expect([25, 24, 23, 22, 26, 27].map((day) => said(day, "ko"))).toEqual(["오늘 오후 3:12", "어제 오후 3:12", "그저께 오후 3:12", "2026. 12. 22. 오후 3:12", "내일 오후 3:12", "모레 오후 3:12"]);
    expect(capturedText("soon", now, "en")).toBeUndefined();
  });
});
