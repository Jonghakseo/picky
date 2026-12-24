/** Conversations with a persona: their words, and when the start sheet and the persona editor can send (`PickyHubVirtualMeetingPresentation`). */
import { t } from "../../../i18n";
import { hubTokens } from "../../../desktop/tokens/hub";
import { PERSONA_LIMIT } from "../constants";
import type { MeetingPersona, MeetingSummary, MeetingTalkMode, PersonaInput, RememberedTalk, StartArguments } from "../types";
import { clock, durationText, ms, sizeText, whenText } from "./format";
import { actionProgress, statusLabel } from "./list";
import { banner } from "./detail";

const { titleMaxLength, contextMaxLength, personaMaxCount } = hubTokens.virtualMeetingPresentation;
/** `MEETING_NO_PERSONA_NAME`: the other side without a persona, whatever the user calls the main agent. */
export const NO_PERSONA_NAME = "Picky";

export const isVirtual = ({ source }: Pick<MeetingSummary, "source">): boolean => source === "virtual";
export const modeName = (mode: MeetingTalkMode): string => t(mode === "handsFree" ? "hub.meetings.virtual.mode.handsFree" : "hub.meetings.virtual.mode.pushToTalk");
export const personaLine = (description: string | undefined): string | undefined => description?.trim() || undefined;

export function virtualRowMeta(meeting: MeetingSummary): string {
  const length = meeting.durationMs === undefined ? undefined : durationText(meeting.durationMs);
  const parts = ((): (string | undefined)[] => {
    switch (meeting.status) {
      case "recording": return [t("hub.meetings.virtual.status.talking")];
      case "paused": return [t("hub.meetings.virtual.status.paused")];
      // The Host says `transcribing` while it waits for the recording's files. Nothing is transcribed.
      case "transcribing":
      case "summarizing": return [t("hub.meetings.status.summarizing")];
      case "ready": return [length, actionProgress(meeting.actionCounts)];
      default: return [statusLabel(meeting), meeting.status === "failed" ? length : undefined];
    }
  })();
  return [meeting.virtual?.personaName ?? NO_PERSONA_NAME, ...parts].filter(Boolean).join(" \u00b7 ");
}

export const virtualHeaderMeta = (meeting: MeetingSummary): string => [whenText(meeting), meeting.virtual?.personaName, meeting.virtual && modeName(meeting.virtual.mode)].filter(Boolean).join(" \u00b7 ");

/** A finished conversation, or one whose notes failed, can go on. */
export const canContinue = (meeting: MeetingSummary): boolean => isVirtual(meeting) && (meeting.status === "ready" || meeting.status === "failed");

export function virtualBanner(meeting: MeetingSummary, now: number, liveElapsedMs?: number): string | undefined {
  switch (meeting.status) {
    case "recording": return t("hub.meetings.virtual.banner.talking", clock(liveElapsedMs ?? now - ms(meeting.startedAt ?? meeting.createdAt)));
    case "paused": return t(meeting.virtual?.pausedBySilence ? "hub.meetings.virtual.banner.pausedBySilence" : "hub.meetings.virtual.banner.paused");
    case "transcribing": return t("hub.meetings.banner.summarizing");
    default: return banner(meeting, now, liveElapsedMs);
  }
}

export const transcriberValue = (mode: MeetingTalkMode | undefined): string => t(mode === "handsFree" ? "hub.meetings.virtual.info.transcriber.apple" : "hub.meetings.virtual.info.transcriber.voiceInput");
export const recordingValue = (bytes: number): string => (bytes > 0 ? t("hub.meetings.virtual.info.recording.value", sizeText(bytes)) : t("hub.meetings.info.size.none"));

export function modeHint(mode: MeetingTalkMode, hasHandsFree: boolean): string {
  if (!hasHandsFree) return t("hub.meetings.virtual.sheet.mode.unavailable");
  return t(mode === "handsFree" ? "hub.meetings.virtual.sheet.mode.handsFree.hint" : "hub.meetings.virtual.sheet.mode.pushToTalk.hint");
}

/** `picky` is Picky as itself, `custom` one written for this talk; anything else is a saved persona. */
export type PersonaChoice = { kind: "picky" | "custom" } | { kind: "saved"; id: string };

export interface StartDraft {
  agenda: string;
  choice: PersonaChoice;
  customDescription: string;
  savesCustom: boolean;
  customName: string;
  context: string;
  mode: MeetingTalkMode;
}

/** A draft on what the user started with last, as far as it still exists. */
export function openedDraft(remembered: RememberedTalk, personas: readonly MeetingPersona[], hasHandsFree: boolean): StartDraft {
  const { personaId, mode } = remembered;
  const choice: PersonaChoice = personaId !== undefined && personas.some(({ id }) => id === personaId) ? { kind: "saved", id: personaId } : { kind: "picky" };
  return { agenda: "", choice, customDescription: "", savesCustom: false, customName: "", context: "", mode: hasHandsFree ? mode : "pushToTalk" };
}

/** A persona chosen here and deleted since: back to Picky. */
export const reconciled = (draft: StartDraft, personas: readonly MeetingPersona[]): StartDraft => {
  const { choice } = draft;
  return choice.kind === "saved" && !personas.some(({ id }) => id === choice.id) ? { ...draft, choice: { kind: "picky" } } : draft;
};

/** What the chosen side is like. A written one shows its own box instead. */
export function choiceLine(choice: PersonaChoice, personas: readonly MeetingPersona[]): string | undefined {
  if (choice.kind === "picky") return t("hub.meetings.virtual.persona.picky.line");
  return choice.kind === "saved" ? personaLine(personas.find(({ id }) => id === choice.id)?.description) : undefined;
}

const LIMITS = { agenda: titleMaxLength, context: contextMaxLength, personaName: PERSONA_LIMIT.name, personaDescription: PERSONA_LIMIT.description, personaFeedback: PERSONA_LIMIT.feedback } as const;
export type LimitedField = keyof typeof LIMITS;

const oneLine = (text: string): string => text.replaceAll("\n", " ").trim();
/** What the command carries of a box. Its `length`, in UTF-16 units, is what the Host counts too. */
const sent = (text: string, field: LimitedField): string => (field === "agenda" || field === "personaName" ? oneLine(text) : text.trim());
const fits = (text: string, field: LimitedField): boolean => sent(text, field).length <= LIMITS[field];
/** Why the dialog's button is off, under the box that holds too much. */
export const tooLong = (text: string, field: LimitedField): string | undefined => (fits(text, field) ? undefined : t("hub.meetings.virtual.sheet.tooLong", LIMITS[field], sent(text, field).length));

export const isPersonaListFull = (personas: readonly MeetingPersona[]): boolean => personas.length >= personaMaxCount;
export const personaLimitLine = (personas: readonly MeetingPersona[]): string | undefined => (isPersonaListFull(personas) ? t("hub.meetings.virtual.personas.limit", personaMaxCount) : undefined);

/** The command for a draft, or undefined while something it needs is missing or too long. */
export function startArguments(draft: StartDraft, personas: readonly MeetingPersona[], hasHandsFree: boolean): StartArguments | undefined {
  const [title, context] = [oneLine(draft.agenda), draft.context.trim()];
  if (title === "" || !fits(draft.agenda, "agenda") || !fits(draft.context, "context")) return undefined;
  const base = { title, savePersona: false, mode: hasHandsFree ? draft.mode : "pushToTalk", ...(context === "" ? {} : { context }) } as const;
  const { choice } = draft;
  if (choice.kind === "picky") return base;
  // One that left the list meanwhile talks as Picky.
  if (choice.kind === "saved") return personas.some(({ id }) => id === choice.id) ? { ...base, personaId: choice.id } : base;
  const description = draft.customDescription.trim();
  if (description === "" || !fits(description, "personaDescription")) return undefined;
  // A full list takes no new persona: the talk goes on with this one unsaved, and needs no name.
  if (!draft.savesCustom || isPersonaListFull(personas)) return { ...base, persona: { name: t("hub.meetings.virtual.persona.oneTimeName"), description } };
  const name = oneLine(draft.customName);
  return name === "" || !fits(name, "personaName") ? undefined : { ...base, persona: { name, description }, savePersona: true };
}

export const rememberedTalk = ({ personaId, mode }: StartArguments): RememberedTalk => ({ mode, ...(personaId === undefined ? {} : { personaId }) });

/** What the persona editor sends, or undefined until it is complete. */
export function personaInput(draft: Required<PersonaInput>): Required<PersonaInput> | undefined {
  const [name, description, feedback] = [oneLine(draft.name), draft.description.trim(), draft.feedback.trim()];
  const isValid = name !== "" && description !== "" && fits(name, "personaName") && fits(description, "personaDescription") && fits(feedback, "personaFeedback");
  return isValid ? { name, description, opens: draft.opens, feedback } : undefined;
}
