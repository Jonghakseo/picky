import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { classifyLink } from "./links";
import { setLocale } from "../i18n";
import type { PickySessionMessage } from "@src/protocol";
import { activityCompletionText, activitySummaryLabel, isTruncated, mergeTurnActivitySnapshots, truncatedMarkdown, visibleActivityCounts } from "./message";
import { activityTurnRanges } from "./tool-history-scope";
import { delayMilliseconds, PRESET_DELAY_SECONDS, resolveCustomTime, sendTimingOptions, tomorrowPreset, TOMORROW_PRESET_HOUR } from "./schedule";
import { stopAlertActions, stopChoice } from "./stop";

describe("stop choice", () => {
  it("stops immediately when nothing runs in the background", () => {
    expect(stopChoice(0, "responding")).toBe("immediate");
  });

  // parity: P02-215, P03-068
  it("asks what to stop while background work runs, and offers only the background when idle", () => {
    expect(stopChoice(2, "responding")).toBe("responseOrAll");
    expect(stopChoice(2, "idle")).toBe("backgroundOnly");
  });

  // parity: P23-030
  it("gives the response/all choice two stop actions plus cancel", () => {
    const actions = stopAlertActions("responseOrAll");
    expect(actions.flatMap((action) => (action.scope ? [action.scope] : []))).toEqual([
      "response",
      "all",
    ]);
    expect(actions.some((action) => action.role === "cancel")).toBe(true);
  });
});

describe("long message fold", () => {
  // parity: P01-025
  it("folds past 8 lines or 500 characters and leaves shorter text alone", () => {
    const nineLines = Array.from({ length: 9 }, (_, index) => `줄 ${index + 1}`).join("\n");
    expect(isTruncated(nineLines)).toBe(true);
    expect(truncatedMarkdown(nineLines).split("\n")).toHaveLength(8);
    expect(truncatedMarkdown(nineLines).endsWith("...")).toBe(true);

    const long = "가".repeat(501);
    expect(isTruncated(long)).toBe(true);
    expect([...truncatedMarkdown(long)].length).toBe(503);

    const short = "짧은 답\n두 줄";
    expect(isTruncated(short)).toBe(false);
    expect(truncatedMarkdown(short)).toBe(short);
  });
});

/** The duration strings, read from the Mac catalog so both surfaces share wording. */
function installDurationStrings(): void {
  const catalog = JSON.parse(readFileSync(new URL("../../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as {
    strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }>;
  };
  const tables: Record<string, Record<string, string>> = { ko: {}, en: {} };
  for (const key of [
    "hud.activity.summary.completedAfter",
    "hud.activity.summary.completedInstantly",
    "hud.activity.summary.duration.seconds",
    "hud.activity.summary.duration.minutes",
    "hud.activity.summary.duration.hours",
  ]) {
    for (const locale of ["ko", "en"]) {
      const value = catalog.strings[key]?.localizations[locale]?.stringUnit.value;
      if (value) tables[locale]![key] = value;
    }
  }
  (globalThis as { __STRINGS__?: unknown }).__STRINGS__ = tables;
}

describe("completed turn duration", () => {
  // parity: P01-129
  it('reads "instantly" up to 5 seconds, then the duration without zero parts', () => {
    installDurationStrings();
    setLocale("ko");
    expect(activityCompletionText(0)).toBe("즉시 완료");
    expect(activityCompletionText(5.9)).toBe("즉시 완료");
    expect(activityCompletionText(6)).toBe("6초 동안 완료");
    expect(activityCompletionText(59)).toBe("59초 동안 완료");
    expect(activityCompletionText(60)).toBe("1분 동안 완료");
    expect(activityCompletionText(125)).toBe("2분 5초 동안 완료");
    expect(activityCompletionText(1140)).toBe("19분 동안 완료");
    expect(activityCompletionText(3600)).toBe("1시간 동안 완료");
    expect(activityCompletionText(3605)).toBe("1시간 5초 동안 완료");
    expect(activityCompletionText(3725)).toBe("1시간 2분 5초 동안 완료");
    setLocale("en");
    expect(activityCompletionText(125)).toBe("Completed in 2m 5s");
    setLocale("ko");
  });
});

describe("activity summary per turn", () => {
  const activity = (id: string, bash: number, createdAt: string): PickySessionMessage => ({
    id,
    kind: "agent_activity",
    createdAt,
    activitySnapshot: { read: 0, bash, edit: 0, write: 0, thinking: 1, other: 0 },
  });
  const message = (id: string, kind: PickySessionMessage["kind"], createdAt: string, extra: Partial<PickySessionMessage> = {}): PickySessionMessage => ({
    id,
    kind,
    createdAt,
    ...extra,
  });

  // parity: P03-085
  it("draws one summary for a turn that background jobs woke several times", () => {
    const merged = mergeTurnActivitySnapshots([
      message("u1", "user_text", "2026-11-05T04:28:50Z", { text: "PoC 해봐" }),
      activity("a1", 15, "2026-11-05T04:30:53Z"),
      message("s1", "system", "2026-11-05T04:30:53Z", { customType: "bash-async-completion", text: "[bash job 1] 빌드" }),
      activity("a2", 3, "2026-11-05T04:31:46Z"),
      message("t1", "agent_text", "2026-11-05T04:55:25Z", { text: "MOSS를 돌리고 있습니다." }),
      activity("a3", 2, "2026-11-05T04:58:00Z"),
      message("u2", "user_text", "2026-11-05T05:00:00Z", { text: "다음" }),
      activity("b1", 1, "2026-11-05T05:00:10Z"),
    ]);

    const summaries = merged.filter((entry) => entry.kind === "agent_activity");
    expect(summaries.map((entry) => [entry.id, entry.createdAt, entry.activitySnapshot?.bash, entry.activitySnapshot?.thinking])).toEqual([
      ["a3", "2026-11-05T04:58:00Z", 20, 3],
      ["b1", "2026-11-05T05:00:10Z", 1, 1],
    ]);
    expect(merged.map((entry) => entry.id)).toEqual(["u1", "s1", "t1", "a3", "u2", "b1"]);
  });

  it("times a turn woken after a question and a background job over the same calls it counts", () => {
    installDurationStrings();
    setLocale("ko");
    // The reported turn: 55 calls up to a question, 3 after the answer, 4 after a finished job woke it.
    const merged = mergeTurnActivitySnapshots([
      message("u0", "user_text", "2026-12-16T07:30:00Z", { text: "이전 요청" }),
      activity("a0", 1, "2026-12-16T07:31:00Z"),
      message("u1", "user_text", "2026-12-16T07:45:38Z", { text: "요청" }),
      activity("a1", 55, "2026-12-16T07:55:52Z"),
      message("q1", "agent_question", "2026-12-16T07:55:52Z"),
      activity("a2", 3, "2026-12-16T08:06:56Z"),
      message("s1", "system", "2026-12-16T08:15:10Z", { originatedBy: "pi_extension", customType: "bash-async-completion", text: "[bash_async job-1] succeeded" }),
      activity("a3", 4, "2026-12-16T08:16:10Z"),
    ]);
    const summaries = merged.filter((entry) => entry.kind === "agent_activity");
    expect(summaries.map((entry) => entry.id)).toEqual(["a0", "a3"]);
    expect(visibleActivityCounts(summaries[1]!.activitySnapshot)).toEqual([{ category: "bash", count: 62 }]);

    const ranges = activityTurnRanges(merged);
    expect(ranges.get("a3")).toEqual({ start: "2026-12-16T07:45:38Z", end: "2026-12-16T08:16:10Z" });
    expect(activitySummaryLabel(ranges.get("a3"))).toBe("30분 32초 동안 완료");
    expect(activitySummaryLabel(ranges.get("a0"))).toBe("1분 동안 완료");
  });

  // parity: P01-129
  it("reads plain completed for activity before the first request", () => {
    installDurationStrings();
    setLocale("ko");
    const ranges = activityTurnRanges([activity("a0", 1, "2026-12-16T07:31:00Z")]);
    expect(ranges.get("a0")).toEqual({ end: "2026-12-16T07:31:00Z" });
    expect(activitySummaryLabel(ranges.get("a0"))).toBe("hud.activity.summary.completed");
  });
});

describe("link classification", () => {
  it("opens http(s) outside and local paths in the file preview", () => {
    expect(classifyLink("https://picky.app/docs")).toEqual({ kind: "external", url: "https://picky.app/docs" });
    expect(classifyLink("/Users/you/Pickles/picky/README.md")).toEqual({
      kind: "file",
      path: "/Users/you/Pickles/picky/README.md",
    });
    expect(classifyLink("docs/remote-pwa-plan.md")).toEqual({ kind: "file", path: "docs/remote-pwa-plan.md" });
  });

  it("refuses to act on other schemes and anchors", () => {
    expect(classifyLink("javascript:alert(1)")).toEqual({ kind: "plain" });
    expect(classifyLink("mailto:someone@example.com")).toEqual({ kind: "plain" });
    expect(classifyLink("#section")).toEqual({ kind: "plain" });
    expect(classifyLink("//evil.example.com")).toEqual({ kind: "plain" });
  });
});

describe("send timing", () => {
  it("has no delay for the rows that do not schedule", () => {
    const now = Date.parse("2026-10-05T14:00:00+09:00");
    expect(delayMilliseconds({ kind: "afterCurrentReply" }, now)).toBeNull();
    expect(delayMilliseconds({ kind: "custom" }, now)).toBeNull();
  });

  // parity: P03-148
  it("measures a preset delay from now and never schedules an absolute time in the past", () => {
    const now = Date.parse("2026-10-05T14:00:00+09:00");
    expect(delayMilliseconds({ kind: "delay", seconds: 300 }, now)).toBe(300_000);
    expect(delayMilliseconds({ kind: "at", at: now - 60_000 }, now)).toBe(1000);
  });

  it("puts the tomorrow preset at 10:00 local, even a minute after midnight", () => {
    const justAfterMidnight = new Date(2026, 9, 5, 0, 1, 0).getTime();
    const target = new Date(tomorrowPreset(justAfterMidnight));
    expect(TOMORROW_PRESET_HOUR).toBe(10);
    expect(target.getHours()).toBe(10);
    expect(target.getMinutes()).toBe(0);
    expect(target.getDate()).toBe(6);
    expect(tomorrowPreset(justAfterMidnight) - justAfterMidnight).toBeGreaterThan(0);
  });
});

describe("send timing menu", () => {
  const options = sendTimingOptions({ now: new Date(2026, 9, 5, 14, 0, 0).getTime(), locale: "en", canSendAfterCurrentReply: true });

  it("offers the Mac's presets: 15 minutes, 1 hour, tomorrow 10:00, then a custom time", () => {
    expect(PRESET_DELAY_SECONDS).toEqual([15 * 60, 60 * 60]);
    expect(options.map((option) => option.timing.kind)).toEqual(["afterCurrentReply", "delay", "delay", "at", "custom"]);
  });

  it("keeps every timed row available, because attachments travel inside the scheduled text", () => {
    expect(options.every((option) => option.enabled)).toBe(true);
  });
});

describe("custom send time", () => {
  const now = new Date(2026, 9, 5, 14, 0, 0).getTime();

  it("turns a local date and time into a delay", () => {
    expect(resolveCustomTime("2026-10-05T15:30", now)).toEqual({ kind: "valid", at: new Date(2026, 9, 5, 15, 30).getTime(), delayMs: 90 * 60 * 1000 });
  });

  it("says why a value cannot be scheduled instead of sending it or ignoring it", () => {
    expect(resolveCustomTime("", now)).toEqual({ kind: "invalid" });
    expect(resolveCustomTime("not a time", now)).toEqual({ kind: "invalid" });
    expect(resolveCustomTime("2026-10-05T13:59", now)).toEqual({ kind: "past" });
    expect(resolveCustomTime("2026-10-05T14:00", now)).toEqual({ kind: "past" });
  });

  it("refuses more than the gateway's seven days ahead, and takes exactly seven", () => {
    expect(resolveCustomTime("2026-10-12T14:01", now)).toEqual({ kind: "tooFar" });
    expect(resolveCustomTime("2026-10-12T14:00", now)).toMatchObject({ kind: "valid" });
  });
});
