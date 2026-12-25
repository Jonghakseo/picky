/** `PickyAlarmStoreTests`. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Alarm } from "@src/features/alarms/schema";
import { AlarmRings } from "./alarm-rings";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const alarm = (id: string, state: Alarm["state"]): Alarm => ({ id, message: `message ${id}`, state, fireAt: "2026-12-01T00:00:00.000Z", createdAt: "2026-12-01T00:00:00.000Z" });
const MINUTE = 60_000;

function rings() {
  const heard: string[] = [];
  const rung = new AlarmRings(({ id }, isReminder) => heard.push(`${id}:${isReminder ? "reminder" : "start"}`));
  rung.listen(true);
  return { heard, rung };
}

// parity: P16-177, P16-178
it("announces a ringing alarm once and reminds three times, five minutes apart (\"stopsRemindingAfterTheLimit\")", () => {
  const { heard, rung } = rings();
  rung.apply([alarm("a", "scheduled")]);
  rung.apply([alarm("a", "ringing")]);
  // A later list with the same ringing alarm, such as after a reconnect.
  rung.apply([alarm("a", "ringing"), alarm("b", "scheduled")]);
  expect(heard).toEqual(["a:start"]);
  vi.advanceTimersByTime(5 * MINUTE - 1);
  expect(heard).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(heard).toEqual(["a:start", "a:reminder"]);
  vi.advanceTimersByTime(60 * MINUTE);
  expect(heard).toHaveLength(4);
  rung.apply([alarm("a", "ringing")]);
  expect(heard).toHaveLength(4);
});

// parity: P16-178
it("rings again when a snoozed alarm comes back, and stops reminding when somebody acted (\"ringsAgainWhenASnoozedAlarmComesBack\")", () => {
  const { heard, rung } = rings();
  rung.apply([alarm("a", "ringing")]);
  rung.apply([alarm("a", "scheduled")]);
  vi.advanceTimersByTime(20 * MINUTE);
  expect(heard).toEqual(["a:start"]);
  rung.apply([alarm("a", "ringing")]);
  expect(heard).toEqual(["a:start", "a:start"]);
});

// parity: P16-179
it("is silent for a missed alarm (\"missedAlarmsShowWithoutSound\")", () => {
  const { heard, rung } = rings();
  rung.apply([alarm("a", "missed")]);
  vi.advanceTimersByTime(20 * MINUTE);
  expect(heard).toEqual([]);
});

it("leaves the ringing to another client until this one shows things to the user", () => {
  const { heard, rung } = rings();
  rung.listen(false);
  rung.apply([alarm("a", "ringing")]);
  expect(heard).toEqual([]);
  rung.listen(true);
  expect(heard).toEqual(["a:start"]);
  rung.listen(false);
  vi.advanceTimersByTime(20 * MINUTE);
  expect(heard).toHaveLength(1);
});
