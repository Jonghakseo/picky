/**
 * What the page remembers of a meeting's notes while it is open (`PickyHubMeetingNotesFollowUp`): the user's fold of the documents, the
 * offer to write the notes again after an edit, and notes that wait for a speaker's new name. Each is about one version of the notes
 * and ends when they are replaced. Nothing is stored.
 */
import type { MeetingDetail, MeetingNotes, MeetingStatus, MeetingSummary, MeetingVoiceName } from "../types";
import { canSummarizeAgain } from "./detail";
import type { DocumentKind } from "./documents";
import { isVoiceNamed, namingRewritesNotes } from "./transcript";

export interface FollowUp {
  isOpen: Readonly<Record<string, boolean>>;
  offers: Readonly<Record<string, { kind: DocumentKind; notes: string }>>;
  rewrites: Readonly<Record<string, { notes: string; since: number }>>;
}
export const NO_FOLLOW_UP: FollowUp = { isOpen: {}, offers: {}, rewrites: {} };

const mark = (notes: MeetingNotes | undefined): string => (notes ? `${notes.runId} ${notes.createdAt}` : "");
function without<Value>(record: Readonly<Record<string, Value>>, id: string): Readonly<Record<string, Value>> {
  const { [id]: _, ...rest } = record;
  return rest;
}

export const foldChosen = (state: FollowUp, id: string, isOpen: boolean): FollowUp => ({ ...state, isOpen: { ...state.isOpen, [id]: isOpen } });

/** A document of a meeting with notes was saved: offer to write them again with it. */
export function documentSaved(state: FollowUp, kind: DocumentKind, meeting: MeetingSummary, notes: MeetingNotes | undefined): FollowUp {
  return notes && canSummarizeAgain(meeting) ? { ...state, offers: { ...state.offers, [meeting.id]: { kind, notes: mark(notes) } } } : state;
}
export function offeredDocument(state: FollowUp, meeting: MeetingSummary, notes: MeetingNotes | undefined): DocumentKind | undefined {
  const offer = state.offers[meeting.id];
  return offer?.notes === mark(notes) && canSummarizeAgain(meeting) ? offer.kind : undefined;
}
export const summarizedAgain = (state: FollowUp, id: string): FollowUp => ({ ...state, offers: without(state.offers, id) });
/** An offer belongs to the meeting the user was just editing. */
export const meetingSelected = (state: FollowUp): FollowUp => ({ ...state, offers: {} });

/** The texts the notes read of the materials. */
const texts = (detail: MeetingDetail): string => JSON.stringify(detail.materials.flatMap(({ id, state, text }) => (state === "read" && text !== undefined ? [[id, text]] : [])).sort());
/** Whether one meeting's materials changed in what the notes read. Another meeting, or one that just arrived, did not change. */
export const materialsChanged = (before: MeetingDetail | undefined, now: MeetingDetail | undefined): boolean => before !== undefined && now !== undefined && before.id === now.id && texts(before) !== texts(now);

/** The Host ignores the same name again. */
export function changesVoice(current: MeetingVoiceName | undefined, name: string | undefined, isMe: boolean): boolean {
  if (isMe) return !current?.me;
  const next = (name ?? "").trim();
  return next === "" ? isVoiceNamed(current) : Boolean(current?.me) || (current?.name ?? "").trim() !== next;
}
/** Undefined when the Host has no reason to write the notes again. */
export function voiceNamed(state: FollowUp, meeting: MeetingSummary, runId: string, notes: MeetingNotes | undefined, now: number): FollowUp | undefined {
  return namingRewritesNotes(meeting, runId) ? { ...state, rewrites: { ...state.rewrites, [meeting.id]: { notes: mark(notes), since: now } } } : undefined;
}
/** `ready`: the notes wait until the user leaves the transcript. `summarizing`: they are being written. */
export const isRewriting = (state: FollowUp, meeting: MeetingSummary, notes: MeetingNotes | undefined): boolean => state.rewrites[meeting.id]?.notes === mark(notes) && (meeting.status === "ready" || meeting.status === "summarizing");
/** The naming made at `since` did not reach the Host. */
export const namingFailed = (state: FollowUp, id: string, since: number): FollowUp => (state.rewrites[id]?.since === since ? { ...state, rewrites: without(state.rewrites, id) } : state);
/** The user left the transcript. A Host that writes nothing now is not going to. */
export const transcriptLeft = (state: FollowUp, id: string, status: MeetingStatus | undefined): FollowUp => (status === "summarizing" ? state : { ...state, rewrites: without(state.rewrites, id) });
/** Drops a rewrite that failed or whose notes were replaced. */
export function settled(state: FollowUp, meeting: MeetingSummary, notes: MeetingNotes | undefined): FollowUp {
  const rewrite = state.rewrites[meeting.id];
  return rewrite && (rewrite.notes !== mark(notes) || meeting.status === "failed") ? { ...state, rewrites: without(state.rewrites, meeting.id) } : state;
}
