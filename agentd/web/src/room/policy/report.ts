/**
 * Which bubbles offer "open as report", and what the report holds.
 *
 * Ports of `PickySessionMessage.openAsReportMarkdown` (Picky/Protocol/PickyAgentProtocolConversation.swift),
 * `compactSummaryReportMarkdown` (Bubbles/PickyCompactStatusViews.swift) and the per-bubble
 * gates of PickyAgentBubbleView.swift and PickyUserBubbleView.swift.
 */
import type { PickySessionMessage } from "../../../../src/protocol";
import { t } from "../i18n";
import { isTruncated } from "./message";
import { localizedPresentationText } from "./presentation-copy";
import { compactSummaryPreview, extensionCustomMessagePresentation, isCompactCompletionMessage, stripAnsi } from "./system-message";
import { userBubbleContent } from "./user-message";

/** Agent replies offer the report from this many characters on, wherever they sit in the turn. */
export const REPORT_MIN_CHARACTERS = 150;

/** Markdown the user can pop open in the reading view; `null` when the message has none. */
export function openAsReportMarkdown(message: PickySessionMessage): string | null {
  if (message.toolImage) return null;
  switch (message.kind) {
    case "agent_text":
    case "user_text":
    case "system": {
      if (message.kind === "system" && isCompactCompletionMessage(message)) {
        const summary = compactSummaryPreview(message.compaction);
        if (summary !== null) return summary;
      }
      const source = localizedPresentationText(message) ?? message.text ?? "";
      const reportText = message.notifyType === undefined ? source : stripAnsi(source);
      const trimmed = reportText.trim();
      return trimmed.length === 0 ? null : trimmed;
    }
    default:
      return null;
  }
}

/**
 * Whether this bubble shows its report button. An agent reply offers it from 150 characters;
 * a user bubble only when it folds its text (or is a skill, which always folds); a compaction
 * row when Pi kept a summary; an extension message always; any other plain system line when
 * it would be cut. A command receipt has no report.
 */
export function offersReport(message: PickySessionMessage): boolean {
  const markdown = openAsReportMarkdown(message);
  if (markdown === null) return false;
  switch (message.kind) {
    case "agent_text":
      return [...markdown].length >= REPORT_MIN_CHARACTERS;
    case "user_text":
      return userBubbleContent(message).foldable;
    case "system":
      if (isCompactCompletionMessage(message)) return compactSummaryPreview(message.compaction) !== null;
      // An extension notice is side information: it expands in place instead.
      if (message.notifyType !== undefined) return false;
      if (extensionCustomMessagePresentation(message)) return true;
      return isTruncated(markdown);
    default:
      return false;
  }
}

/** The report window's title: the Pickle's name with what kind of message it is. */
export function reportTitle(message: Pick<PickySessionMessage, "kind">, pickleTitle: string): string {
  const name = pickleTitle.trim();
  if (message.kind === "agent_text") return t("hud.report.document.response", name);
  if (message.kind === "user_text") return t("hud.report.document.request", name);
  return t("hud.report.document.message", name);
}
