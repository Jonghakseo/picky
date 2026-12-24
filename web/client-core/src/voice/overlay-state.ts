/**
 * What one display's overlay page draws of a turn: the state of topic `overlay/<display>`. Points and rectangles are the page's: from the
 * display's top left corner, y growing downward. JSON only.
 */
import type { TurnView } from "../interaction/turn-composition";
import { promptBubbleDisplayText } from "../interaction/cursor-voice-policy";
import type { Point, Rect } from "../interaction/geometry";
import type { AgentAnnotation, AnnotationPathCommand, PointerTarget } from "../interaction/interaction-state";
import type { ReadingPosition } from "../interaction/interaction-projection";
import type { CursorVoiceState } from "../interaction/voice-machine";
import type { DisplayInfo } from "./ports";

export type OverlayDrawing = Omit<AgentAnnotation, "displayFrame">;

export interface OverlayPointer {
  readonly id: string;
  readonly at: Point;
  readonly label?: string;
  /** How long it stays before it flies back or on. The page reports with `pointerReturned` and `pointerParked`. */
  readonly seconds?: number;
  readonly returnsToCursor: boolean;
  readonly parksAtTarget: boolean;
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
  readonly isReplyDismissed: boolean;
}

export type OverlayTopic = `overlay/${string}`;

/** Display ids may hold any character. */
export function overlayTopic(displayID: string): OverlayTopic {
  return `overlay/${displayID}`;
}

function isOn(frame: Rect, display: Rect): boolean {
  return frame.x === display.x && frame.y === display.y && frame.width === display.width && frame.height === display.height;
}

export function overlayState(view: TurnView, pointer: PointerTarget | undefined, { frame }: DisplayInfo, isVisible: boolean): OverlayState {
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
  return {
    isVisible,
    cursor,
    prompt: promptBubbleDisplayText(promptBubble) || null,
    bubble: bubble.text === undefined ? null : { text: bubble.text, identity: bubble.identity ?? null },
    reading: reading ?? null,
    drawings: projection.agentAnnotations.filter(({ displayFrame }) => isOn(displayFrame, frame)).map(drawing),
    canDismissDrawings: projection.showsAgentAnnotationDismissControl,
    pointer: pointer && isOn(pointer.displayFrame, frame)
      ? { id: pointer.id, at: local(pointer.screenLocation), label: pointer.bubbleText, seconds: pointer.duration, returnsToCursor: pointer.returnsToCursor, parksAtTarget: pointer.parksAtTarget }
      : null,
    isTurnInFlight,
    isReplyDismissed,
  };
}
