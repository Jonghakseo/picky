/** The meeting as the dock's row says it (`PickyHUDDockMeetingPolicy.content`), from the state its card draws. */
import type { SymbolName } from "@ui/icon/Icon";
import { clockText, elapsedText, isActionDone, isMicOpen, meetingGlyph, type MeetingCardModel } from "@ui/hud-panels/model/meeting";
import { t } from "@ui/i18n";
import type { MeetingNotice } from "../dock/model";

type Tone = MeetingNotice["tone"];

export function dockMeeting(meeting: MeetingCardModel): MeetingNotice {
  const { phase, elapsed, title } = meeting;
  const { symbol } = meetingGlyph(phase);
  const timer = elapsedText(elapsed);
  const row = (detail: string, tone: Tone, more: Partial<MeetingNotice> & { symbol?: SymbolName } = {}): MeetingNotice => ({ title, detail, tone, symbol, ...more });
  switch (phase.kind) {
    case "live": case "liveUnavailable": {
      if (phase.isPaused) return row(t("meeting.dock.paused", timer), "neutral");
      if (phase.health === "stalled") return row(t("meeting.dock.stalled", timer), "caution");
      if (phase.health === "silent") return row(t("meeting.dock.silent", timer), "warning");
      const words = phase.kind === "live" ? phase.lines.at(-1)?.text : undefined;
      return words ? row(words, "recording", { timer, keepsEnd: true }) : row(t("meeting.dock.listening", timer), "recording");
    }
    case "upcoming": return row(phase.minutes > 0 ? t("meeting.dock.upcoming", phase.minutes) : t("meeting.dock.upcoming.now"), "accent");
    case "detectedCall": return row(t("meeting.dock.detected"), "accent");
    case "summarizing": return row(t("meeting.dock.summarizing"), "accent");
    case "groqWait": return row(t("meeting.dock.groqWait", clockText(phase.resumeAt)), "caution", { symbol: "clock" });
    case "done": {
      const open = phase.actions.filter((action) => !isActionDone(action)).length;
      return row(open > 0 ? t("meeting.dock.ready", open) : t("meeting.dock.ready.none"), "success");
    }
    case "conversation": {
      const isPaused = phase.floor === "paused" || phase.floor === "pausedBySilence";
      return row(isPaused ? t("meeting.dock.paused", timer) : timer, phase.floor === "pausedBySilence" ? "caution" : isMicOpen(phase.floor, phase.mode) ? "recording" : "neutral");
    }
  }
}
