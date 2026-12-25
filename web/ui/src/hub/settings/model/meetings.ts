/** The meeting cards between the voice cards (`PickyHubMeetingTranscriberSettingsCard`, `PickyHubMeetingAutomationSettingsCard`). */
import { t } from "../../../i18n";
import type { MenuOption } from "../../components/menus";

export interface MeetingSettings {
  /** `apple`, or `groq:` and a model. */
  transcriber: string;
  calendarSync: boolean;
  briefings: boolean;
  briefingAuto: boolean;
  briefingLeadMinutes: number;
  briefingInstructions: string;
  detectCalls: boolean;
  liveCandidates: boolean;
}
/** What the dimmed cards show until the Host has sent its own. */
export const DEFAULT_MEETING_SETTINGS: MeetingSettings = { transcriber: "apple", calendarSync: true, briefings: true, briefingAuto: false, briefingLeadMinutes: 10, briefingInstructions: "", detectCalls: true, liveCandidates: true };

const TRANSCRIBERS = ["apple", "groq:whisper-large-v3-turbo", "groq:whisper-large-v3"];
const LEADS = [5, 10, 15, 30, 60];
const INSTRUCTIONS_LIMIT = 2_000;

export function transcriberName(transcriber: string): string {
  switch (transcriber) {
    // The recognizer of this computer: the Mac calls it by Apple's name, Windows by the PC.
    case "apple": return t("hub.meetings.transcriber.apple");
    case "file": return t("hub.meetings.transcriber.file");
    case "virtual": return t("hub.meetings.virtual.transcriber");
    case "groq:whisper-large-v3-turbo": return t("hub.meetings.transcriber.groqFast");
    case "groq:whisper-large-v3": return t("hub.meetings.transcriber.groqAccurate");
    default: return transcriber.startsWith("groq:") ? `Groq ${transcriber.slice("groq:".length)}` : transcriber;
  }
}

/** A value set from the command line is listed too, so the menu never shows what the Host does not have. */
export const transcriberOptions = (current: string): MenuOption<string>[] => (TRANSCRIBERS.includes(current) ? TRANSCRIBERS : [...TRANSCRIBERS, current]).map((value) => ({ value, title: transcriberName(value) }));
export const leadOptions = (current: number): MenuOption<number>[] => (LEADS.includes(current) ? LEADS : [...LEADS, current].sort((a, b) => a - b)).map((value) => ({ value, title: t("settings.meetings.briefingLead.option", value) }));

/** What a save sends: a long paste is cut instead of refused whole. */
export const normalizedInstructions = (text: string): string => [...text.trim()].slice(0, INSTRUCTIONS_LIMIT).join("");
