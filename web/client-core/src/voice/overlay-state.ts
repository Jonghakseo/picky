/**
 * What one display's overlay page draws of a turn: the state of topic `overlay/<display>`. Points and rectangles are the page's: from the
 * display's top left corner, y growing downward. JSON only.
 */
import type { GuidePill } from "../interaction/guide-session";
import type { TurnView } from "../interaction/turn-composition";
import { isProgressive } from "../interaction/turn-composition";
import { promptBubbleDisplayText } from "../interaction/cursor-voice-policy";
import type { Point, Rect } from "../interaction/geometry";
import type { AgentAnnotation, AnnotationPathCommand, PointerTarget } from "../interaction/interaction-state";
import type { ReadingPosition } from "../interaction/interaction-projection";
import type { CursorVoiceState } from "../interaction/voice-machine";
import type { DeviceHold, FlightPace, MascotEffect } from "./device-mascot";
import type { DisplayInfo } from "./ports";

export type OverlayDrawing = Omit<AgentAnnotation, "displayFrame">;

/** Picky at work in an app, for the card beside the pointer. */
export interface DeviceControlLine {
  readonly app: string;
  readonly label: string;
}

export interface OverlayPointer {
  readonly id: string;
  readonly at: Point;
  readonly label?: string;
  /** How long it stays before it flies back or on. The page reports with `pointerReturned` and `pointerParked`. */
  readonly seconds?: number;
  readonly returnsToCursor: boolean;
  readonly parksAtTarget: boolean;
  /** Set while a device control run holds the mascot: how fast it flies there. */
  readonly pace?: FlightPace;
}

export interface OverlayState {
  /** Fade everything out when false. */
  readonly isVisible: boolean;
  readonly cursor: CursorVoiceState;
  /** The words that were just recognized, shortened. */
  readonly prompt: string | null;
  /** `identity` changes with the reply; the bubble may shrink only then. */
  readonly bubble: { readonly text: string; readonly identity: string | null } | null;
  readonly reading: ReadingPosition | null;
  readonly drawings: readonly OverlayDrawing[];
  readonly canDismissDrawings: boolean;
  readonly pointer: OverlayPointer | null;
  /** The pill that stops the turn, and whether it may still close the reply. */
  readonly isTurnInFlight: boolean;
  /** A device control run, whoever started it. The pill stands for it too, and stops it. */
  readonly deviceControl: DeviceControlLine | null;
  readonly isReplyDismissed: boolean;
  /** Reply text is in the bubble while its sentences still arrive. */
  readonly isStreaming: boolean;
  /** A request was sent and nothing of the answer is there yet. */
  readonly isWaiting: boolean;
  /** The reply is told along with drawings. With no text in the bubble yet, no card shows. */
  readonly isNarrated: boolean;
  /** On the display it belongs to. Its buttons are `voice.guideDone` and `voice.guideStop`. */
  readonly guide: GuidePill | null;
  /** The mascot stays on an element while Picky operates an app: it shows even when the user has it turned off. */
  readonly isHeldByDevice: boolean;
  /** To play once for each new `id`. */
  readonly mascotEffect: MascotEffect | null;
}

/** What the turn itself does not know. */
export interface OverlayExtras {
  readonly guide?: GuidePill;
  readonly hold?: DeviceHold;
  readonly effect?: MascotEffect;
  readonly deviceControl?: DeviceControlLine;
  /** A drawing with what is known of its look by now. */
  readonly look?: (annotation: AgentAnnotation) => AgentAnnotation;
}

export type OverlayTopic = `overlay/${string}`;

/** Display ids may hold any character. */
export function overlayTopic(displayID: string): OverlayTopic {
  return `overlay/${displayID}`;
}

function isOn(frame: Rect, display: Rect): boolean {
  return frame.x === display.x && frame.y === display.y && frame.width === display.width && frame.height === display.height;
}

/** `at`: on the page. */
function overlayPointer({ id, bubbleText, duration, returnsToCursor, parksAtTarget }: PointerTarget, at: Point, pace: FlightPace | undefined): OverlayPointer {
  return { id, at, label: bubbleText, seconds: duration, returnsToCursor, parksAtTarget, ...(pace ? { pace } : {}) };
}

export function overlayState(view: TurnView, pointer: PointerTarget | undefined, { frame }: DisplayInfo, isVisible: boolean, { guide, hold, effect, deviceControl, look = (annotation) => annotation }: OverlayExtras = {}): OverlayState {
  const local = ({ x, y }: Point): Point => ({ x: x - frame.x, y: frame.y + frame.height - y });
  const localPath = (command: AnnotationPathCommand): AnnotationPathCommand =>
    command.type === "cubic" ? { type: "cubic", to: local(command.to), control1: local(command.control1), control2: local(command.control2) } : { type: command.type, to: local(command.to) };
  const drawing = ({ displayFrame: _, point, endPoint, rect, pathCommands, ...rest }: AgentAnnotation): OverlayDrawing => ({
    ...rest,
    point: point && local(point),
    endPoint: endPoint && local(endPoint),
    rect: rect && { ...local({ x: rect.x, y: rect.y + rect.height }), width: rect.width, height: rect.height },
    pathCommands: pathCommands?.map(localPath),
  });
  const { cursor, promptBubble, bubble, reading, isTurnInFlight, isReplyDismissed, projection } = view;
  const isHeldByDevice = pointer !== undefined && hold?.pointerID === pointer.id && isOn(pointer.displayFrame, frame);
  return {
    isVisible,
    cursor,
    prompt: promptBubbleDisplayText(promptBubble) || null,
    bubble: bubble.text === undefined ? null : { text: bubble.text, identity: bubble.identity ?? null },
    reading: reading ?? null,
    drawings: projection.agentAnnotations.filter(({ displayFrame }) => isOn(displayFrame, frame)).map((annotation) => drawing(look(annotation))),
    canDismissDrawings: projection.showsAgentAnnotationDismissControl,
    pointer: pointer && isOn(pointer.displayFrame, frame) ? overlayPointer(pointer, local(pointer.screenLocation), isHeldByDevice ? hold.pace : undefined) : null,
    isTurnInFlight: isTurnInFlight || deviceControl !== undefined,
    deviceControl: deviceControl ?? null,
    isReplyDismissed,
    isStreaming: isProgressive(projection),
    isWaiting: projection.isWaitingForCursorResponse,
    isNarrated: projection.state.activeVisualNarrationIdentity !== undefined,
    guide: guide ?? null,
    isHeldByDevice,
    mascotEffect: isHeldByDevice ? (effect ?? null) : null,
  };
}
