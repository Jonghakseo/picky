import { expect, it } from "vitest";
import type { MeetingSettings, MeetingSummary } from "@src/domain/meeting";
import { briefedInDock } from "./told-by-dock";

const NOW = Date.parse("2026-12-01T09:00:00.000Z");
const planned = (id: string, minutes: number, part: Partial<MeetingSummary> = {}): MeetingSummary => ({ id, title: id, status: "planned", event: { title: id, start: new Date(NOW + minutes * 60_000).toISOString() }, briefingItemId: `mail-${id}`, ...part }) as MeetingSummary;
const settings = (part: Partial<MeetingSettings> = {}): MeetingSettings => ({ briefings: true, briefingLeadMinutes: 10, ...part }) as MeetingSettings;
const told = (meetings: MeetingSummary[], dismissed: string[] = [], held: MeetingSettings | null = settings()) => briefedInDock(meetings, dismissed, held, NOW);

// parity: P22-213
it("is the next meeting whose row says that its briefing is there or being written", () => {
  expect(told([planned("later", 9), planned("next", 5)])).toBe("next");
  expect(told([planned("next", 5, { briefingItemId: undefined, briefingWriting: { since: "2026-12-01T08:59:00.000Z" } })])).toBe("next");
  expect(told([planned("next", 5, { briefingItemId: undefined })])).toBeUndefined();
  // No row for it yet, not any more, or closed by the user.
  expect([told([planned("next", 11)]), told([planned("next", -11)]), told([planned("next", 5)], ["next"])]).toEqual([undefined, undefined, undefined]);
  expect([told([planned("next", 25)], [], settings({ briefingLeadMinutes: 30 })), told([planned("next", 5)], [], null), told([planned("next", 5)], [], settings({ briefings: false }))]).toEqual(["next", "next", undefined]);
  expect(told([planned("next", 5), { ...planned("now", 0), status: "recording" }])).toBeUndefined();
});
