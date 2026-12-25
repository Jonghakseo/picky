/** What the Hub's pages make of the meeting topics of client-core. */
import { readFileSync } from "node:fs";
import { signal } from "@preact/signals";
import { expect, it } from "vitest";
import type { CommandOutcome } from "../../../client-core/src/page/protocol";
import { RecordedSource } from "../page/source";
import { MEETING_SETTINGS, meetingsState } from "../testing/panels";
import type { HubHost } from "./host";
import { meetingPlayback } from "./shared/meeting-playback";
import { meetingSettings } from "./shared/meeting-settings";

// parity: P17-168
it("a meeting setting shows at once, and goes back with an error when the Host refuses it", async () => {
  const source = new RecordedSource({ meetings: { ...meetingsState(), loaded: false, settings: null } });
  const answers: ((outcome: CommandOutcome) => void)[] = [];
  source.answer = () => new Promise((resolve) => { answers.push(resolve); });
  const { state, change } = meetingSettings({ source, isConnected: signal(true) } as unknown as HubHost);
  expect(state.value).toEqual({ settings: null, changeFailed: false });
  source.set("meetings", meetingsState());
  const first = change({ briefingLeadMinutes: 30 });
  const second = change({ detectCalls: false });
  expect(state.value.settings).toEqual({ ...MEETING_SETTINGS, briefingLeadMinutes: 30, detectCalls: false });
  answers[0]!({ ok: false, error: { code: "meetingWriteFailed", message: "no", uncertain: false } });
  await first;
  expect(state.value).toEqual({ settings: { ...MEETING_SETTINGS, detectCalls: false }, changeFailed: true });
  answers[1]!({ ok: true, value: null });
  await second;
  expect(state.value).toEqual({ settings: { ...MEETING_SETTINGS, detectCalls: false }, changeFailed: false });
  expect(source.sent.map(({ args }) => args)).toEqual([{ briefingLeadMinutes: 30 }, { detectCalls: false }]);
});

// parity: P17-197, P11-116
it("the player is there once the chosen meeting's own recording is open, and not for another's", async () => {
  const source = new RecordedSource({});
  let chosen: string | undefined = "a";
  const { port, follow } = meetingPlayback(source, () => chosen);
  follow();
  port.load([]);
  const open = { meetingId: "a", isReady: true, isPlaying: false, positionMs: 0, durationMs: 60_000 };
  source.set("meetingPlayback", { ...open, isReady: false });
  expect(port.state.value.isReady).toBe(false);
  source.set("meetingPlayback", open);
  expect(port.state.value).toEqual({ isReady: true, isPlaying: false, positionMs: 0, durationMs: 60_000 });
  port.play();
  port.seek(5_000);
  port.stop();
  expect(source.sent).toEqual([{ name: "meetingPlayback.load", args: { meetingId: "a" } }, { name: "meetingPlayback.play", args: {} }, { name: "meetingPlayback.seek", args: { ms: 5_000 } }, { name: "meetingPlayback.stop", args: {} }]);
  chosen = "b";
  source.set("meetingPlayback", { ...open, isPlaying: true });
  expect(port.state.value.isReady).toBe(false);
});

// parity: P17-161
it("every word about meetings exists in Korean and in English", () => {
  type Unit = { stringUnit?: { value?: string } };
  type Entry = { localizations?: Record<string, Unit & { variations?: { plural?: Record<string, Unit> } }> };
  const { strings } = JSON.parse(readFileSync(new URL("../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as { strings: Record<string, Entry> };
  const keys = Object.keys(strings).filter((key) => /^(meeting|hub\.meetings|settings\.meetings)\./.test(key));
  expect(keys.length).toBeGreaterThan(200);
  const isMissing = (key: string, language: string): boolean => {
    const words = strings[key]!.localizations?.[language];
    const forms = words?.variations?.plural ? Object.values(words.variations.plural) : [words];
    return forms.some((form) => !form?.stringUnit?.value?.trim());
  };
  expect(keys.flatMap((key) => ["ko", "en"].filter((language) => isMissing(key, language)).map((language) => `${key} ${language}`))).toEqual([]);
});
