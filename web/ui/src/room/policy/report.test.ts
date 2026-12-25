import { describe, expect, it } from "vitest";

import type { PickySessionMessage } from "@src/protocol";
import { offersReport, openAsReportMarkdown, REPORT_MIN_CHARACTERS } from "./report";

function message(partial: Partial<PickySessionMessage>): PickySessionMessage {
  return { id: "m1", kind: "agent_text", createdAt: "2026-11-09T01:00:00.000Z", ...partial };
}

describe("open as report", () => {
  // parity: P01-014
  it("offers an agent reply from 150 characters, wherever it sits", () => {
    expect(offersReport(message({ text: "가".repeat(REPORT_MIN_CHARACTERS - 1) }))).toBe(false);
    expect(offersReport(message({ text: "가".repeat(REPORT_MIN_CHARACTERS) }))).toBe(true);
    // The count is characters, not UTF-16 units.
    expect(offersReport(message({ text: "😀".repeat(REPORT_MIN_CHARACTERS - 1) }))).toBe(false);
  });

  it("offers a user message only when its bubble folds it", () => {
    expect(offersReport(message({ kind: "user_text", text: "짧은 요청" }))).toBe(false);
    expect(offersReport(message({ kind: "user_text", text: Array.from({ length: 10 }, (_, i) => `줄 ${i}`).join("\n") }))).toBe(true);
    // A skill always folds, so it always offers the full text.
    expect(offersReport(message({ kind: "user_text", text: "/skill:unslop 다듬어 줘" }))).toBe(true);
  });

  it("has no report for a command receipt, a tool image, or a blank message", () => {
    expect(openAsReportMarkdown(message({ kind: "command_receipt", text: "/review a" }))).toBeNull();
    expect(openAsReportMarkdown(message({ kind: "system", toolImage: { toolName: "read", path: "/a.png" }, text: "x" }))).toBeNull();
    expect(openAsReportMarkdown(message({ text: "   \n" }))).toBeNull();
  });

  it("reports the kept summary of a compaction, and nothing when Pi kept none", () => {
    const compacted = message({ kind: "system", presentation: { code: "sessionCompacted" }, text: "Session compacted" });
    const withSummary = { ...compacted, compaction: { tokensBefore: 90_000, summary: "  지금까지의 요약  " } };
    expect(offersReport(withSummary)).toBe(true);
    expect(openAsReportMarkdown(withSummary)).toBe("지금까지의 요약");
    expect(offersReport({ ...compacted, compaction: { tokensBefore: 90_000 } })).toBe(false);
  });

  it("keeps an extension notice in place and strips terminal escapes from a report", () => {
    expect(offersReport(message({ kind: "system", notifyType: "info", text: "가".repeat(400) }))).toBe(false);
    expect(openAsReportMarkdown(message({ kind: "system", notifyType: "info", text: "\u001b[31m빨강\u001b[0m" }))).toBe("빨강");
    // A tagged extension message is always offered.
    expect(offersReport(message({ kind: "system", customType: "prompt-suggest", text: "한 줄" }))).toBe(true);
  });

  it("reports Picky's own sentence instead of the daemon's English", () => {
    const cancelled = message({ kind: "system", text: "Cancelled by user", presentation: { code: "sessionCancelledByUser" } });
    // No catalog in this test: the key stands for the sentence the phone would show.
    expect(openAsReportMarkdown(cancelled)).toBe("hud.message.cancelledByUser");
  });
});
