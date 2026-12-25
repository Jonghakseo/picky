/**
 * Which message a control of the shared room belongs to. The room opens reports, tool calls and queued edits inside itself and names no
 * message in its markup, while the desktop shows them beside the card. So the card counts: the room draws its rows in the
 * conversation's order and leaves out only the oldest, so the nth control from the end is of the nth message from the end that has one.
 */
import type { PickySessionMessage } from "@src/protocol";
import { bubbleKind, mergeTurnActivitySnapshots } from "@ui/room/policy/message";
import { messageBodyText } from "@ui/room/policy/presentation-copy";
import { offersReport } from "@ui/room/policy/report";
import { extensionCustomMessagePresentation } from "@ui/room/policy/system-message";
import { userBubbleContent } from "@ui/room/policy/user-message";

type Messages = readonly PickySessionMessage[];

function nthFromEnd<T>(root: ParentNode, selector: string, own: Element, candidates: readonly T[]): T | undefined {
  const drawn = [...root.querySelectorAll(selector)];
  const index = drawn.indexOf(own);
  return index < 0 ? undefined : candidates[candidates.length - (drawn.length - index)];
}

/** A plain system line is drawn as a reply is, and only when it says something. */
const isAgentBubble = (message: PickySessionMessage): boolean => {
  const kind = bubbleKind(message);
  return kind === "agentText" || (kind === "systemText" && messageBodyText(message).trim() !== "");
};
/** A pull request hand-off and a message of links alone have a line instead of a bubble. */
const isUserBubble = (message: PickySessionMessage): boolean => bubbleKind(message) === "userText" && !message.githubActivity && !userBubbleContent(message).onlyReferences;

const USER = ".bubble-unit:has(> .row > .bubble--user)";
const EXTENSION = ".bubble-unit:has(> .row > .xmsg)";

/** The message whose "open as report" was pressed. */
export function reportMessage(control: Element, room: ParentNode, messages: Messages): PickySessionMessage | undefined {
  if (control.matches(".open-report")) return nthFromEnd(room, ".open-report", control, messages.filter((message) => isAgentBubble(message) && offersReport(message)));
  const compacted = control.closest(".compact-done");
  if (compacted) return nthFromEnd(room, ".compact-done", compacted, messages.filter((message) => bubbleKind(message) === "compactCompletion"));
  const unit = control.closest(".bubble-unit");
  if (!unit || unit.closest(".pending-send")) return undefined;
  if (unit.matches(EXTENSION)) return nthFromEnd(room, EXTENSION, unit, messages.filter((message) => bubbleKind(message) === "extensionCustomMessage" && extensionCustomMessagePresentation(message)));
  // What is still on its way comes after the conversation.
  const user = `${USER}:not(.pending-send *)`;
  return unit.matches(user) ? nthFromEnd(room, user, unit, messages.filter(isUserBubble)) : undefined;
}

/** The activity summary whose line was pressed. A turn has one, however often it wrote one down. */
export function activityMessage(line: Element, room: ParentNode, messages: Messages): PickySessionMessage | undefined {
  return nthFromEnd(room, ".activity", line, mergeTurnActivitySnapshots([...messages]).filter((message) => bubbleKind(message) === "activitySummary"));
}

/** The newest reply, for the key that opens it as a report. */
export const latestReply = (messages: Messages): PickySessionMessage | undefined => messages.filter((message) => message.kind === "agent_text" && (message.text ?? "").trim() !== "").at(-1);

/** The room's own edit button of a message that waits: held ones and timed ones are rows of one kind, in that order. */
export function editButton(room: ParentNode, kind: "held" | "followUp" | "timed", index: number, counts: { steers: number; held: number }): HTMLElement | undefined {
  const rows = kind === "followUp" ? room.querySelectorAll(".msgs > .steer:not(.pending-send)") : room.querySelectorAll(".msgs > .scheduled-row:not(.cron-run-row)");
  const row = rows[index + (kind === "followUp" ? counts.steers : kind === "timed" ? counts.held : 0)];
  // Send now, edit, delete.
  return row?.querySelectorAll<HTMLElement>("button")[1];
}
