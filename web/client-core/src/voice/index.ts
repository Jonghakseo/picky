/**
 * The voice around the machines of `../interaction/`: ports, the running turn, the recorder, the speech services and the overlay's state.
 * What a file ports is named at its top. Not here yet, and what each will plug into:
 *
 * - Real audio and keys: `CapturePort`, `PlaybackPort`, `KeyInputPort`, `ContextPort` (ports.ts), answered by the native helper.
 * - An engine on this computer: `RecognizerPort.open`. The system's voice: `SystemVoicePort.synthesize`.
 * - A page: `VoiceRuntime.overlay(display)` is the state of `overlay/<display>`; it answers with the `voice.*` commands
 *   (`voice-side.ts`). Ink comes in through `takeScreenChoice`; no page draws it yet.
 * - Meetings: `MeetingSide` takes the talk key, `yieldSpeech` frees the loudspeaker, and `talk-machine.ts` decides what is said. A hands-free
 *   listener will need `CapturePort.open` with echo removed, and `RecognizerPort.open` for its words.
 */
export { ContextCapture } from "./context-capture";
export type { ContextSettings, DisplayOverrides, InkCapture, ScreenChoice } from "./context-capture";
export { listEdgeVoices, readEdgeEndpoint } from "./edge-voice";
export type { EdgeVoiceInfo } from "./edge-voice";
export { overlayTopic } from "./overlay-state";
export type { OverlayDrawing, OverlayPointer, OverlayState, OverlayTopic } from "./overlay-state";
export * from "./ports";
export { INITIAL_TALK_STATE, reduceTalk } from "./talk-machine";
export type { TalkEffect, TalkInput, TalkState } from "./talk-machine";
export { checkTranscription } from "./transcription";
export type { ConnectionCheck } from "./transcription";
export { uploadService } from "./transcription-services";
export { VoiceRuntime } from "./turn-runtime";
export type { ArmedPickle, MeetingSide, RuntimeSettings, SubmitOutcome, VoiceRuntimeOptions } from "./turn-runtime";
export { VoiceHostLink } from "./voice-host";
export { VoiceSide } from "./voice-side";
export type { VoiceHost } from "./voice-host";
export { transcriptionChoice } from "./voice-settings";
export type { SecretPort, VoiceEnvironment, VoiceSettings } from "./voice-settings";
