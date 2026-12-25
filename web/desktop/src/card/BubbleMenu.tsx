/**
 * The menu of the right mouse button in the conversation: on a message (PickyAgentBubbleSurfaceView.swift, PickyUserBubbleSurfaceView.swift),
 * and on a picture (PickyToolImageBubbleView.swift, PickyScreenContextThumbnailsView.swift).
 */
import type { PickySessionMessage } from "@src/protocol";
import type { PickyReplyReference } from "@src/protocol-reply-reference";
import { t } from "@ui/i18n";
import { bubbleKind } from "@ui/room/policy/message";
import { messageBodyText } from "@ui/room/policy/presentation-copy";
import { replyReference } from "@ui/room/policy/reply";
import { extensionCustomMessagePresentation } from "@ui/room/policy/system-message";
import { userBubbleContent } from "@ui/room/policy/user-message";
import type { MenuItem } from "../hud/Popups";
import { canOpenAsReport } from "./rows/Aside";

export interface BubbleMenuActions {
  copyText(text: string): void;
  reply(reply: PickyReplyReference): void;
  editInComposer(text: string): void;
  openReport(message: PickySessionMessage): void;
  openFile(path: string): void;
  revealFile(path: string): void;
}

/** `selection`: what is selected inside this message. */
export function messageMenu(message: PickySessionMessage, selection: string, actions: BubbleMenuActions): MenuItem[] {
  const kind = bubbleKind(message);
  const isUser = kind === "userText";
  const isReply = kind === "agentText";
  const request = isUser ? userBubbleContent(message) : undefined;
  const own = request ? request.actionText : isReply || kind === "systemText" ? messageBodyText(message) : kind === "extensionCustomMessage" ? extensionCustomMessagePresentation(message)?.fullText : undefined;
  const text = own?.trim() ? own : undefined;
  if (text === undefined) return [];
  // Links that are lines under the bubble are not quoted, and without anything else there is nothing to quote.
  const quoted = request && request.references.length > 0 ? request.expanded : text;
  const answer = (words: string) => (): void => { const reply = replyReference(isUser ? "user" : "assistant", words); if (reply) actions.reply(reply); };
  return [
    // The system's own Copy on the Mac.
    ...(selection.trim() ? [{ label: t("hud.report.copy"), onSelect: () => actions.copyText(selection) }] : []),
    { label: t("hud.extensionMessage.copy"), onSelect: () => actions.copyText(text) },
    ...((isUser || isReply) && quoted.trim() ? [{ label: t("hud.message.reply"), onSelect: answer(quoted) }] : []),
    ...((isUser || isReply) && selection.trim() ? [{ label: t("hud.message.replyToSelection"), onSelect: answer(selection) }] : []),
    ...(isUser ? [{ label: t("hud.message.editInComposer"), onSelect: () => actions.editInComposer(text) }] : []),
    ...(canOpenAsReport(message) ? [{ label: t("hud.extensionMessage.openAsReport"), onSelect: () => actions.openReport(message) }] : []),
  ];
}

/** `showDetails`: of a screenshot. A picture a tool read has only the two ways to its file. */
export function pictureMenu(path: string, showDetails: (() => void) | undefined, actions: BubbleMenuActions): MenuItem[] {
  return [
    ...(showDetails ? [{ label: t("hud.toolImage.open.help"), onSelect: () => actions.openFile(path) }, { label: t("hud.screenContext.showDetails"), onSelect: showDetails }, "separator" as const] : []),
    { label: t("hud.artifacts.action.reveal"), onSelect: () => actions.revealFile(path) },
    { label: t("hud.artifacts.action.copyPath"), onSelect: () => actions.copyText(path) },
  ];
}
