/**
 * Reads the events and states of `contracts/voice/` scenarios. They are written as Swift encodes them: `{ "<case>": { fields } }`, a
 * payload without a name under `_0`, points as `[x, y]`, rectangles as `[[x, y], [width, height]]`, and dictionaries keyed by UUID
 * as a flat list of keys and values.
 */
import type { Point, Rect } from "../geometry";
import type { InteractionCorrelation, InteractionEvent } from "../interaction-event";
import { normalizedOriginSource, normalizedReplyKind } from "../interaction-event";
import type {
  AgentAnnotation,
  AnnotationPathCommand,
  ContextOwner,
  InteractionState,
  OutputPhase,
  OverlayPhase,
  PointerPhase,
  PointerTarget,
  QueuedSpeechReply,
  ReplaceTextAppearance,
  ResolvedVisualNarrationVisual,
} from "../interaction-state";
import { INITIAL_INTERACTION_STATE } from "../interaction-state";
import type { VoiceEvent } from "../voice-machine";

// A fixture is trusted test data in Swift's encoding, not input from outside, so its fields are read without a schema.
// eslint-disable-next-line typescript/no-explicit-any -- see above; every reader below gives the value its type
type Json = any;
type Fields = Record<string, Json>;

/** Seconds from the scenario's start to the clock of the machines. */
export type Clock = (seconds: number) => number;

/** The one case an encoded Swift enum names, with its fields. */
function caseOf(encoded: Fields): [name: string, fields: Fields] {
  const [entry] = Object.entries(encoded);
  if (!entry) throw new Error("an encoded case is empty");
  return entry;
}

function point([x, y]: [number, number]): Point {
  return { x, y };
}

function rect([[x, y], [width, height]]: [[number, number], [number, number]]): Rect {
  return { x, y, width, height };
}

function optional<Value, Result>(value: Value | undefined | null, read: (value: Value) => Result): Result | undefined {
  return value === undefined || value === null ? undefined : read(value);
}

/** The fields as they are, without the ones Swift would leave out. */
function present(fields: Fields): Json {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== null));
}

function pointerTarget(fields: Fields): PointerTarget {
  const { screenLocation, displayFrame, returnsToCursor = true, parksAtTarget = false } = fields;
  return { ...present(fields), screenLocation: point(screenLocation), displayFrame: rect(displayFrame), returnsToCursor, parksAtTarget };
}

function pathCommand(encoded: Fields): AnnotationPathCommand {
  const [type, fields] = caseOf(encoded);
  if (type !== "cubic") return { type: type as "move" | "line", to: point(fields._0) };
  return { type, to: point(fields.to), control1: point(fields.control1), control2: point(fields.control2) };
}

function replaceAppearance(encoded: Fields): ReplaceTextAppearance {
  const [type, fields] = caseOf(encoded);
  return type === "sampled" ? { type, style: present(fields._0) } : { type: type as "pending" | "unavailable" };
}

function annotation(fields: Fields): AgentAnnotation {
  return {
    ...present(fields),
    displayFrame: rect(fields.displayFrame),
    point: optional(fields.point, point),
    endPoint: optional(fields.endPoint, point),
    rect: optional(fields.rect, rect),
    pathCommands: optional(fields.pathCommands, (commands: Fields[]) => commands.map(pathCommand)),
    replaceAppearance: optional(fields.replaceAppearance, replaceAppearance),
    spotlight: fields.spotlight ?? false,
    visualStyle: fields.visualStyle ?? { palette: "actionBlue", keyline: "light" },
  };
}

function visual(encoded: Fields): ResolvedVisualNarrationVisual {
  const [type, { _0: payload }] = caseOf(encoded);
  return type === "point" ? { type, target: pointerTarget(payload) } : { type: "annotations", annotations: payload.map(annotation) };
}

/** Older recordings name the context `contextId`, the session `sessionId`, and put one `source` where origin and kind are now. */
function reply(fields: Fields): Json {
  const { source, contextId, sessionId, speechId, pointerId, timerId, ...rest } = fields;
  const { contextID = contextId, sessionID = sessionId, speechID = speechId, pointerID = pointerId, timerID = timerId } = rest;
  return present({ ...rest, contextID, sessionID, speechID, pointerID, timerID });
}

function origins(fields: Fields, isLegacyTolerant: boolean): Json {
  const read = (name: "originSource" | "replyKind", normalize: (raw: string | undefined) => string): string | undefined => {
    const written = fields[name];
    if (written !== undefined && written !== null) return normalize(written);
    return isLegacyTolerant ? normalize(fields.source) : undefined;
  };
  return present({ ...reply(fields), originSource: read("originSource", normalizedOriginSource), replyKind: read("replyKind", normalizedReplyKind) });
}

export function decodeInteractionEvent(encoded: Fields): InteractionEvent {
  const [type, fields] = caseOf(encoded);
  switch (type) {
    case "permissionsChanged":
      return { type, permissions: present(fields) };
    case "quickReply":
      return { type, ...origins(fields, true) };
    case "narrationChunk":
      return { type, shouldSpeak: true, shouldSpeakFinalReply: false, leadingBreak: "space", ...origins(fields, false) };
    case "streamedQuickReplyFinal":
    case "visualNarrationSegmentSentence":
      return { type, ...origins(fields, false) } as InteractionEvent;
    case "visualNarrationSegmentPrepared":
      return { type, identity: fields.identity, visual: visual(fields.visual) };
    case "pointerRequested":
      return { type, target: pointerTarget(fields) };
    case "agentAnnotationsRequested":
      return { type, mode: fields.mode, annotations: fields.annotations.map(annotation) };
    case "agentAnnotationSceneMismatched":
      return { type, identity: fields.identity, reason: fields.mismatchReason };
    default:
      return { type, ...reply(fields) } as InteractionEvent;
  }
}

export function decodeCorrelation(encoded: Fields | undefined): InteractionCorrelation {
  return encoded ? present(encoded) : { source: "unknown" };
}

/** `now` is not written in an event: it is the step's time. */
export function decodeVoiceEvent(encoded: Fields, now: number): VoiceEvent {
  const [type, fields] = caseOf(encoded);
  const defaults: Fields = type === "loadingStarted" ? { promptBubbleVisibility: "visible" } : type === "agentReply" ? { shouldSpeak: true } : {};
  return { type, now, ...defaults, ...present(fields) } as VoiceEvent;
}

function output(encoded: Fields, clock: Clock): OutputPhase {
  const [type, fields] = caseOf(encoded);
  return present({ ...fields, type, minimumDisplayUntil: optional(fields.minimumDisplayUntil, clock) });
}

function pointer(encoded: Fields): PointerPhase {
  const [type, fields] = caseOf(encoded);
  return type === "idle" ? { type } : { type: type as "requested", target: pointerTarget(fields._0) };
}

function overlay(encoded: Fields): OverlayPhase {
  const [type, fields] = caseOf(encoded);
  if (type === "visible") return { type, reasons: new Set(fields.reason) };
  return { type, ...fields } as OverlayPhase;
}

function byUUID<Value>(flat: Json[] | undefined, read: (value: Json) => Value): Map<string, Value> {
  const entries = new Map<string, Value>();
  for (let index = 0; index < (flat?.length ?? 0); index += 2) entries.set(flat?.[index], read(flat?.[index + 1]));
  return entries;
}

function byName<Value>(encoded: Fields | undefined, read: (value: Json) => Value): Map<string, Value> {
  return new Map(Object.entries(encoded ?? {}).map(([name, value]) => [name, read(value)]));
}

function queuedReply(fields: Fields): QueuedSpeechReply {
  return { leadingBreak: "space", ...present(fields) };
}

/** A state written by the fixture. Fields it leaves out have their initial value; dates are seconds from the scenario's start. */
export function decodeInteractionState(encoded: Fields | undefined, clock: Clock): InteractionState {
  if (!encoded) return INITIAL_INTERACTION_STATE;
  const plain = (value: Fields): Json => present(value);
  const owner = (value: Fields): ContextOwner => {
    const [type, fields] = caseOf(value);
    return { type, ...fields } as ContextOwner;
  };
  const phase = (value: Fields): Json => {
    const [type, fields] = caseOf(value);
    return { type, ...present(fields) };
  };
  return {
    ...INITIAL_INTERACTION_STATE,
    ...present(encoded),
    input: optional(encoded.input, phase) ?? INITIAL_INTERACTION_STATE.input,
    output: optional(encoded.output, (value: Fields) => output(value, clock)) ?? INITIAL_INTERACTION_STATE.output,
    pointer: optional(encoded.pointer, pointer) ?? INITIAL_INTERACTION_STATE.pointer,
    overlay: optional(encoded.overlay, overlay) ?? INITIAL_INTERACTION_STATE.overlay,
    pendingAnnotationPointerTargets: (encoded.pendingAnnotationPointerTargets ?? []).map(pointerTarget),
    agentAnnotations: (encoded.agentAnnotations ?? []).map(annotation),
    pendingTextInputs: byUUID(encoded.pendingTextInputs, plain),
    pendingVoiceInputs: byUUID(encoded.pendingVoiceInputs, plain),
    contextOwnership: byName(encoded.contextOwnership, owner),
    queuedSpeechReplies: (encoded.queuedSpeechReplies ?? []).map(queuedReply),
    finalNarrationSpeechContextIDs: new Set(encoded.finalNarrationSpeechContextIDs),
    visualNarrationSegments: byName(encoded.visualNarrationSegments, (value) => ({ ...present(value), visual: optional(value.visual, visual) })),
    visualNarrationSpeechMarkers: byUUID(encoded.visualNarrationSpeechMarkers, plain),
    visualNarrationClearSpeechIDs: new Set(encoded.visualNarrationClearSpeechIDs),
    streamedNarrationContextIDs: new Set(encoded.streamedNarrationContextIDs),
    pendingAgentAnnotations: (encoded.pendingAgentAnnotations ?? []).map((value: Fields) => ({ ...present(value), annotation: annotation(value.annotation) })),
    dueAgentAnnotationIDs: new Set(encoded.dueAgentAnnotationIDs),
    annotationSpeechAnchor: optional(encoded.annotationSpeechAnchor, clock),
    lastDisplayMessage: optional(encoded.lastDisplayMessage, (value: Fields) => ({ ...present(value), updatedAt: clock(value.updatedAt) })),
    pendingAgentRequestsBySession: byName(encoded.pendingAgentRequestsBySession, plain),
  };
}
