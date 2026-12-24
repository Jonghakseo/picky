/** Small voice policies of `Picky/Companion/CompanionVoicePolicies.swift`: the cursor's look, the prompt bubble's text, and the repeat guard. */
import type { QuickReplyKind } from "./interaction-state";
import { trimmed } from "./text";
import type { CursorVoiceState, PromptBubble } from "./voice-machine";

export interface CursorVoiceInputs {
  readonly machineState: CursorVoiceState;
  /** The key is held or a keyboard recording runs. */
  readonly isCapturingVoiceInput: boolean;
  /** Speech recognition finishes a transcript, or the recorder prepares. */
  readonly isFinalizingTranscript: boolean;
  readonly hasPendingAgentResponse: boolean;
  readonly isCoordinatorSpeaking: boolean;
  readonly isWaitingForCursorResponse: boolean;
  /** Reply text is in the bubble, maybe before its voice starts, so the cursor must not also say it is waiting. */
  readonly isShowingProgressiveResponse: boolean;
}

/** One order for everything that can claim the cursor: capture, then playback, then waiting, then rest. */
export function resolveCursorVoiceState(inputs: CursorVoiceInputs): CursorVoiceState {
  if (inputs.isCapturingVoiceInput || inputs.machineState === "listening") return "listening";
  if (inputs.machineState === "responding" || inputs.isCoordinatorSpeaking || inputs.isShowingProgressiveResponse) return "responding";
  const waits = inputs.machineState === "processing" || inputs.isFinalizingTranscript || inputs.hasPendingAgentResponse || inputs.isWaitingForCursorResponse;
  return waits ? "processing" : "idle";
}

const PROMPT_PREVIEW_CHARACTERS = 280;

/** What the prompt bubble writes. Only the bubble is cut; the whole transcript is sent. */
export function promptBubbleDisplayText(bubble: PromptBubble): string {
  if (bubble.type !== "recognized") return "";
  const preview: string[] = [];
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(bubble.text)) {
    if (preview.length === PROMPT_PREVIEW_CHARACTERS) return `${trimmed(preview.join(""))}…`;
    preview.push(segment);
  }
  return bubble.text;
}

export interface SpokenReplyRecord {
  readonly key: string;
  readonly at: number;
}

const REPEAT_WINDOW_SECONDS = 1;

/**
 * The daemon can deliver one reply twice, for example after a reconnect. A repeat within a second is not spoken again. Every reply is
 * remembered, so a steady stream of repeats stays quiet.
 */
export function checkRepeatedReply(
  last: SpokenReplyRecord | undefined,
  reply: { readonly contextID: string; readonly replyKind: QuickReplyKind; readonly sessionID?: string; readonly text: string },
  now: number,
): { readonly isRepeat: boolean; readonly last: SpokenReplyRecord } {
  const key = [reply.contextID, reply.replyKind, reply.sessionID ?? "", reply.text].join("\u001F");
  return { isRepeat: last?.key === key && now - last.at <= REPEAT_WINDOW_SECONDS, last: { key, at: now } };
}
