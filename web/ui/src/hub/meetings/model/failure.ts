/** What the page says when something failed (`PickyMeetingFailureCopy`, `PickyHubMeetingsPresentation.errorMessage`). The Host's own English never shows. */
import { t } from "../../../i18n";

/** The sentence for a refused command, by its code. */
export function errorMessage(error: unknown): string {
  switch ((error as { code?: string } | undefined)?.code) {
    case "disconnected": return t("hub.meetings.error.disconnected");
    case "timedOut": return t("hub.meetings.error.timedOut");
    case "meetingNotFound": return t("hub.meetings.error.notFound");
    case "meetingRecordingBusy": return t("hub.meetings.error.recordingBusy");
    case "meetingWrongState": return t("hub.meetings.error.wrongState");
    case "meetingNoWorker": return t("hub.meetings.error.noWorker");
    case "meetingActionBusy": return t("hub.meetings.error.actionBusy");
    case "meetingMemoChanged": return t("hub.meetings.error.memoChanged");
    case "meetingImportInvalid": return t("hub.meetings.error.importInvalid");
    case "meetingWriteFailed": return t("hub.meetings.error.writeFailed");
    case "meetingsUnavailable": return t("hub.meetings.error.unavailable");
    case "meetingPersonaNotFound": return t("hub.meetings.virtual.error.personaNotFound");
    default: return t("hub.meetings.error.generic");
  }
}

const NO_AUDIO = "hub.meetings.failure.noAudio";
const HOST_STOPPED = "hub.meetings.failure.hostStopped";
/** Sentences the Host and the recording app store as the reason (`agentd/src/host/meeting-service.ts`, `AppReason` in Swift). */
const MICROPHONE_OFF = "Microphone access is off for Picky. Turn it on in System Settings > Privacy & Security > Microphone, then record again.";
const SPEECH_OFF = "Speech Recognition is off for Picky. Turn it on in System Settings > Privacy & Security > Speech Recognition, then transcribe again.";
const REASONS: Readonly<Record<string, string>> = {
  "The Host stopped before the notes were written. Summarize again.": HOST_STOPPED,
  "No audio was captured.": NO_AUDIO,
  "The meeting has no audio to transcribe.": NO_AUDIO,
  "Nothing could be recovered from this recording.": NO_AUDIO,
  "The meeting has no transcript to summarize.": "hub.meetings.failure.noTranscript",
  "Screen Recording is off for Picky. Turn it on in System Settings > Privacy & Security > Screen & System Audio Recording, then record again.": "hub.meetings.failure.screenRecording",
  [MICROPHONE_OFF]: "hub.meetings.failure.microphone",
  [SPEECH_OFF]: "hub.meetings.failure.speechRecognition",
  "No Groq API key is saved. Add one in Picky's settings, or transcribe with Apple instead.": "hub.meetings.failure.groqKey",
};
/** A conversation is not recorded or transcribed again, so it has sentences of its own. */
const VIRTUAL_REASONS: Readonly<Record<string, string>> = {
  [MICROPHONE_OFF]: "hub.meetings.virtual.failure.microphone",
  [SPEECH_OFF]: "hub.meetings.virtual.failure.speechRecognition",
  "Hands-free needs macOS 26 or later. Use push to talk instead.": "hub.meetings.virtual.failure.handsFree",
  "Speech recognition does not support this language on this Mac.": "hub.meetings.virtual.failure.language",
};

/** The banner of a failed meeting: a reason the user can act on, else the step its button runs again. */
export function failureText(reason: string | undefined, step: "summarize" | "retranscribe" | undefined, isVirtual: boolean): string {
  const known = reason === undefined ? undefined : REASONS[reason];
  if (isVirtual) {
    const own = reason === undefined ? undefined : VIRTUAL_REASONS[reason];
    if (own) return t(own);
    if (known === NO_AUDIO || known === HOST_STOPPED) return t(known);
    return t(step === "summarize" ? "hub.meetings.banner.failed.summarize" : "hub.meetings.virtual.banner.failed");
  }
  if (known) return t(known);
  return t(step === "summarize" ? "hub.meetings.banner.failed.summarize" : step === "retranscribe" ? "hub.meetings.banner.failed.transcribe" : "hub.meetings.banner.failed");
}
