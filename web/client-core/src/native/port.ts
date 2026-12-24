import type { VoicePorts } from "../voice/ports";

/**
 * Everything the native helper does for client-core: the microphone, the speaker, the keys, the recognizer, the system's voice, and
 * the screen (`../voice/ports.ts` says what each part owes). The shell starts the helper and hands this over with
 * `ClientCore.nativeEvents.attach`; the function it gets back is for the end of the helper, wanted or not. A helper that was started
 * again is a new `NativePort`: nothing of the old one is asked any more, and what it still reports is ignored.
 *
 * While none is attached the voice is off, and topic `voice` says so.
 */
export type NativePort = VoicePorts;

export interface NativeEvents {
  attach(native: NativePort): () => void;
}
