/**
 * The phone marks a Pickle with a clock when a Cron run or a timed message will
 * reach it, and words the next one the way the Mac dock does.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { setLocale, t } from "./i18n";
import { cronRuleText, nextSchedule, nextScheduleText, upcomingCronRuns } from "./schedule-marks";

/** The keys this module uses, read from the Mac catalog so both surfaces share wording. */
beforeAll(() => {
  const catalog = JSON.parse(readFileSync(new URL("../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as {
    strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }>;
  };
  const tables: Record<string, Record<string, string>> = { ko: {}, en: {} };
  for (const key of Object.keys(catalog.strings)) {
    if (!key.startsWith("dock.schedule.") && !key.startsWith("hub.calendar.")) continue;
    for (const locale of ["ko", "en"]) {
      const value = catalog.strings[key]?.localizations[locale]?.stringUnit.value;
      if (value) tables[locale]![key] = value;
    }
  }
  (globalThis as { __STRINGS__?: unknown }).__STRINGS__ = tables;
});

const now = new Date("2026-10-27T14:00:00").getTime();
const at = (offsetMinutes: number) => new Date(now + offsetMinutes * 60_000).toISOString();

describe("nextSchedule", () => {
  it("picks the earliest upcoming of the next message and the Cron runs", () => {
    const runs = [{ id: "r", name: "r", nextRunAt: at(90) }];
    expect(nextSchedule({ nextScheduledMessageAt: at(30), cronRuns: runs }, now)).toEqual({ kind: "message", at: now + 30 * 60_000 });
    // A message the phone's clock already passed falls back to the run.
    expect(nextSchedule({ nextScheduledMessageAt: at(-1), cronRuns: runs }, now)).toEqual({ kind: "cronRun", at: now + 90 * 60_000 });
    expect(nextSchedule({}, now)).toBeNull();
  });

  it("drops runs that are due already and orders the rest", () => {
    const runs = [
      { id: "b", name: "b", nextRunAt: at(120) },
      { id: "past", name: "past", nextRunAt: at(-5) },
      { id: "a", name: "a", nextRunAt: at(60) },
    ];
    expect(upcomingCronRuns(runs, now).map((run) => run.id)).toEqual(["a", "b"]);
  });
});

describe("wording", () => {
  it("says when and what, like the Mac's detail line", () => {
    setLocale("ko");
    expect(nextScheduleText({ kind: "message", at: now + 30 * 60_000 }, now, "ko")).toBe("30분 후 전송");
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    expect(nextScheduleText({ kind: "cronRun", at: tomorrow.getTime() }, now, "ko")).toMatch(/^내일 .*9:00 실행$/);
  });

  it("words the repeat rule the way the Hub calendar does", () => {
    setLocale("ko");
    expect(cronRuleText({ schedule: "0 9 * * *" })).toBe(t("hub.calendar.dailyAt", "09:00"));
    expect(cronRuleText({ schedule: "30 8,18 * * 1-5" })).toBe(t("hub.calendar.weekdaysAt", "08:30, 18:30"));
    expect(cronRuleText({ schedule: "*/15 * * * *" })).toBe(t("hub.calendar.everyMinutes", 15));
    expect(cronRuleText({ schedule: "0 9 * * 1" })).toBe(t("hub.calendar.customSchedule"));
    expect(cronRuleText({ once: true })).toBe(t("hub.calendar.once"));
  });
});
