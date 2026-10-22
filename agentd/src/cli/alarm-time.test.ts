import { describe, expect, it } from "vitest";
import { AlarmTimeError, formatAlarmTime, parseAlarmAt, parseAlarmDuration } from "./alarm-time.js";

// Local wall-clock time, so the tests hold in any time zone.
const now = new Date(2026, 9, 23, 17, 0, 0, 0);

describe("parseAlarmAt", () => {
  it("reads HH:MM as later today in local time", () => {
    expect(parseAlarmAt("18:20", now)).toEqual(new Date(2026, 9, 23, 18, 20));
    expect(parseAlarmAt("9:05", new Date(2026, 9, 23, 8, 0))).toEqual(new Date(2026, 9, 23, 9, 5));
  });

  it("refuses a time that already passed today instead of moving it to tomorrow", () => {
    expect(() => parseAlarmAt("06:00", now)).toThrow(AlarmTimeError);
    expect(() => parseAlarmAt("17:00", now)).toThrow(/already passed today/);
  });

  it("reads a local date and time, and an ISO timestamp with an offset", () => {
    expect(parseAlarmAt("2026-10-24 09:50", now)).toEqual(new Date(2026, 9, 24, 9, 50));
    expect(parseAlarmAt("2026-10-24T09:50", now)).toEqual(new Date(2026, 9, 24, 9, 50));
    expect(parseAlarmAt("2030-01-01T00:00:00Z", now).toISOString()).toBe("2030-01-01T00:00:00.000Z");
  });

  it("rejects malformed and impossible times", () => {
    for (const input of ["", "6pm", "24:00", "18:60", "2026-02-30 10:00", "2026-10-24", "2026-10-24T09:50:00"]) {
      expect(() => parseAlarmAt(input, now), input).toThrow(AlarmTimeError);
    }
  });
});

describe("parseAlarmDuration", () => {
  it("reads minutes and hours", () => {
    expect(parseAlarmDuration("10m")).toBe(10 * 60_000);
    expect(parseAlarmDuration("90min")).toBe(90 * 60_000);
    expect(parseAlarmDuration("1h")).toBe(60 * 60_000);
    expect(parseAlarmDuration("1h30m")).toBe(90 * 60_000);
  });

  it("rejects durations without a unit or of zero length", () => {
    for (const input of ["", "10", "0m", "5s", "m", "1d"]) {
      expect(() => parseAlarmDuration(input), input).toThrow(AlarmTimeError);
    }
  });
});

describe("formatAlarmTime", () => {
  it("shows only the clock for today and the date otherwise", () => {
    expect(formatAlarmTime(new Date(2026, 9, 23, 18, 20).toISOString(), now)).toBe("18:20");
    expect(formatAlarmTime(new Date(2026, 9, 24, 9, 5).toISOString(), now)).toBe("2026-10-24 09:05");
  });
});
