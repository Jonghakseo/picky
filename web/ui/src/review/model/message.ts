/**
 * The message a review sends to the Pickle and what the bar under the viewer shows. Ports `PickyReviewPromptBuilder`
 * (PickyReviewPolicies.swift) and `PickyReviewSendBarPresentation` (PickyReviewSending.swift).
 */
import { anchorLabel, commentsIntro, isWorkingTreeScope, sendSummary, t } from "../copy";
import { revisionKey, type ReviewComment, type ReviewScope } from "./types";

export interface MessageInput {
  readonly scopeText: string;
  readonly scope: ReviewScope;
  readonly comments: readonly ReviewComment[];
  readonly overallNote: string;
  readonly shortHash: (hash: string) => string;
}

/** Undefined when nothing is left to send. A heading names its version whenever a reader could assume another one. */
export function reviewMessage(input: MessageInput): string | undefined {
  const pending = input.comments.filter((comment) => !comment.isSent);
  const overall = input.overallNote.trim();
  if (pending.length === 0 && overall === "") return undefined;
  const lines = [pending.length === 0 ? t("hud.review.prompt.overallIntro") : commentsIntro(pending.length), t("hud.review.prompt.scope", input.scopeText)];
  const groups = new Map<string, { path: string; comments: ReviewComment[] }>();
  for (const comment of pending) {
    // A removed line of a renamed file counts in the file as it was named then.
    const path = comment.anchor.sourcePath ?? comment.anchor.path;
    const key = `${revisionKey(comment.anchor.revision)}\u0000${path}`;
    const group = groups.get(key);
    if (group) group.comments.push(comment);
    else groups.set(key, { path, comments: [comment] });
  }
  const namesWorkingTree = !isWorkingTreeScope(input.scope) || pending.some((comment) => comment.anchor.revision !== "workingTree");
  for (const { path, comments } of groups.values()) {
    const { revision } = comments[0]!.anchor;
    const version = revision !== "workingTree" ? t("hud.review.prompt.atCommit", input.shortHash(revision.commit)) : namesWorkingTree ? t("hud.review.prompt.workingTree") : undefined;
    lines.push("", version === undefined ? `## ${path}` : `## ${path} (${version})`);
    for (const comment of comments) {
      lines.push(`- ${anchorLabel(comment.anchor)}: ${comment.text}`);
      for (const quoted of comment.excerpt.split("\n")) lines.push(`  > ${quoted}`);
    }
  }
  if (overall !== "") lines.push("", t("hud.review.prompt.overall", overall));
  return lines.join("\n");
}

export type SendState = { readonly kind: "idle" | "sending" } | { readonly kind: "failed"; readonly message: string };

export interface SendBar {
  readonly status: { readonly kind: "hint" } | { readonly kind: "summary" | "failed"; readonly text: string };
  /** The send control, or a quiet button that opens the sheet to write an overall comment. */
  readonly action: { readonly kind: "send"; readonly isEnabled: boolean } | { readonly kind: "writeOverallNote" };
}

export function sendBar(pendingCount: number, hasOverallNote: boolean, state: SendState): SendBar {
  // With nothing pending an earlier failure is about nothing any more.
  if (pendingCount === 0 && !hasOverallNote) return { status: { kind: "hint" }, action: { kind: "writeOverallNote" } };
  return {
    status: state.kind === "failed" ? { kind: "failed", text: state.message } : { kind: "summary", text: sendSummary(pendingCount, hasOverallNote) },
    action: { kind: "send", isEnabled: state.kind !== "sending" },
  };
}

export function canSend(pendingCount: number, overallNote: string, state: SendState): boolean {
  return (pendingCount > 0 || overallNote.trim() !== "") && state.kind !== "sending";
}
