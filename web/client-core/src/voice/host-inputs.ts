/** What the Host's events mean for the turn: `CompanionManager.applyAgentEvent`. Only the events a turn hears are here; the session fold has the others. */
import type { EventEnvelope, PickyAnnotationOverlayRequest } from "@src/protocol";
import type { HostFrame } from "../host/host-client";
import type { ResolvedVisualNarrationVisual } from "../interaction/interaction-state";
import type { TurnInput } from "../interaction/turn-state";
import type { StyleOf } from "./drawing-looks";
import { resolveAnnotations, resolvePointer } from "./overlay-requests";
import type { VoiceLanguage } from "./voice-text";
import { voiceText } from "./voice-text";

type Event<Type extends EventEnvelope["type"]> = Extract<EventEnvelope, { type: Type }>;

export interface HostInputOptions {
  readonly language: () => VoiceLanguage;
  /** Picky's own sentence for a reply that the daemon names by a code instead of a text. Without one the reply's text stays. */
  readonly presentation?: (reply: Event<"quickReply">) => string | undefined;
  /** The colors of the strokes on the screenshot a request draws on. */
  readonly styles?: (request: PickyAnnotationOverlayRequest) => StyleOf;
}

/** Whether a phone or a messenger started the turn that the event is about (`MainTurnEventSchema`). */
export function isOfRemoteTurn({ remoteChannel }: HostFrame): boolean {
  return typeof remoteChannel === "string";
}

type Readers = { readonly [Type in EventEnvelope["type"]]?: (event: Event<Type>, options: HostInputOptions) => TurnInput | undefined };

function visualOf({ identity, visual }: Event<"mainVisualNarrationSegmentPrepared">, { styles }: HostInputOptions): ResolvedVisualNarrationVisual | undefined {
  const { contextId, contextGeneration } = visual.request;
  if (contextId !== identity.contextId || contextGeneration !== identity.contextGeneration) return undefined;
  if (visual.kind === "point") {
    const target = resolvePointer(visual.request);
    return target && { type: "point", target };
  }
  const annotations = resolveAnnotations(visual.request, styles);
  return annotations && { type: "annotations", annotations };
}

const READERS: Readers = {
  quickReply: (event, { presentation }) => ({
    type: "quickReply",
    contextID: event.contextId,
    text: presentation?.(event) ?? event.text,
    originSource: event.originSource,
    replyKind: event.replyKind,
    sessionID: event.sessionId,
    inputID: event.inputId,
    didStreamNarration: event.didStreamNarration,
  }),
  mainNarrationChunk: ({ contextId, text, leadingBreak, originSource, replyKind, sessionId }) => ({ type: "narrationChunk", contextID: contextId, text, leadingBreak: leadingBreak ?? "space", originSource, replyKind, sessionID: sessionId }),
  mainVisualNarrationSegmentPrepared: (event, options) => {
    const visual = visualOf(event, options);
    return visual && { type: "segmentPrepared", identity: event.identity, visual };
  },
  mainVisualNarrationSegmentSentence: ({ identity, index, text, originSource, replyKind, sessionId }) => ({ type: "segmentSentence", identity, index, text, originSource, replyKind, sessionID: sessionId }),
  mainVisualNarrationSegmentCommitted: ({ identity, text, sentenceCount }) => ({ type: "segmentCommitted", identity, text, sentenceCount }),
  mainTurnSettled: ({ contextId }) => ({ type: "mainTurnSettled", contextID: contextId }),
  mainActivityUpdated: ({ activity }) => ({ type: "activityChanged", isLive: activity !== undefined }),
  externalEntryAccepted: ({ contextId, sessionId }) => (sessionId === undefined ? undefined : { type: "externalAccepted", contextID: contextId, sessionID: sessionId }),
  extensionUiRequest: ({ request }) => ({ type: "noticeShown", text: request.prompt ?? request.title ?? "Agent is waiting for input" }),
  /** One that answers a command of this client goes to whoever sent it. */
  error: ({ message }) => ({ type: "agentFailed", message }),
  pointerOverlayRequested: ({ request }, { language }) => {
    const target = resolvePointer(request);
    const label = target?.bubbleText;
    const text = target ? (label === undefined ? voiceText(language(), "agent.summary.pointingScreenAnon") : voiceText(language(), "agent.summary.pointingScreen", label)) : voiceText(language(), "agent.summary.overlayFailed");
    return { type: "overlayRequested", contextID: request.contextId, generation: request.contextGeneration, text, ...(target ? { event: { type: "pointerRequested", target } } : {}) };
  },
  annotationOverlayRequested: ({ request }, { language, styles }) => {
    const { mode, contextId: contextID, contextGeneration: generation } = request;
    if (mode === "clear") return { type: "overlayRequested", event: { type: "agentAnnotationsRequested", mode, annotations: [] } };
    const annotations = resolveAnnotations(request, styles);
    if (!annotations) return { type: "overlayRequested", contextID, generation, text: voiceText(language(), "agent.summary.overlayFailed") };
    const text = `Showing ${annotations.length} screen annotation${annotations.length === 1 ? "" : "s"}.`;
    return { type: "overlayRequested", contextID, generation, text, event: { type: "agentAnnotationsRequested", mode, annotations } };
  },
};

/** Undefined for an event that changes nothing of the turn. */
export function turnInputOf(frame: HostFrame, options: HostInputOptions): TurnInput | undefined {
  if (!Object.hasOwn(READERS, frame.type)) return undefined;
  const read = READERS[frame.type as keyof Readers] as ((event: HostFrame, options: HostInputOptions) => TurnInput | undefined) | undefined;
  return read?.(frame, options);
}
