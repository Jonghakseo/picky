/**
 * TypeScript port of `PickyConversationComposerView.submissionText`
 * (`Picky/HUD/Conversation/PickyConversationComposerView+Policy.swift`).
 *
 * The phone's uploads land on the Mac as files, so a message with attachments
 * is the draft followed by their paths. A draft starting with `!` is the
 * exception: it would hit agentd's shell shortcut and the appended paths would
 * run as part of the command, so there the paths go first and the message no
 * longer starts with `!`. A leading space cannot mark it instead, because
 * `parseUserBashInput` and the hops before it trim the text.
 */
export function submissionTextWithAttachments(draft: string, attachmentPaths: readonly string[]): string {
  const trimmedDraft = draft.trim();
  const paths = appendAttachmentPaths("", attachmentPaths);
  if (paths.length > 0 && trimmedDraft.startsWith("!")) return `${paths}\n${trimmedDraft}`;
  return appendAttachmentPaths(trimmedDraft, attachmentPaths);
}

/** Mirror of `draftText(afterAppendingDroppedFilePaths:to:)`. */
export function appendAttachmentPaths(draft: string, attachmentPaths: readonly string[]): string {
  const normalized = attachmentPaths.map((path) => path.trim()).filter((path) => path.length > 0);
  if (normalized.length === 0) return draft;
  const dropped = normalized.join("\n");
  if (draft.trim().length === 0) return dropped;
  if (draft.endsWith("\n")) return draft + dropped;
  return `${draft}\n${dropped}`;
}

/** Mirror of `bashMode(in:)`; used for the audit log's shell-command field. */
export function bashCommandIn(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("!")) return undefined;
  const isPrivate = trimmed.startsWith("!!");
  const command = trimmed.slice(isPrivate ? 2 : 1).trim();
  return command.length > 0 ? command : undefined;
}
