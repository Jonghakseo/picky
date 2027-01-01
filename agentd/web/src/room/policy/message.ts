/**
 * Which bubble a journal message becomes, and how a long user message folds.
 *
 * Swift sources: `PickyConversationBubbleKind` (PickyConversationListView.swift),
 * `PickyAgentResponsePreview` (Bubbles/PickyAgentBubbleView.swift) and
 * `PickyErrorBubbleView.isRecoverableRuntimeRace`. The `system` branch lives in
 * `policy/system-message.ts`, which is where the HUD keeps it too.
 */
import type { PickyAgentSession, PickySessionMessage } from "../../../../src/protocol";
import { parseTimestamp } from "../format";
import { t } from "../i18n";
import type { ToolHistoryRange } from "./tool-history-scope";
import {
  extensionCustomMessagePresentation,
  isBackgroundWorkVisible,
  isCompactCompletionMessage,
  isCompactFailureMessage,
  isStoppedForMessageNotice,
} from "./system-message";

export type BubbleKind =
  | "userText"
  | "agentText"
  | "question"
  | "questionFallback"
  | "error"
  | "activitySummary"
  | "toolImage"
  | "compactCompletion"
  | "compactFailure"
  | "notify"
  | "extensionCustomMessage"
  | "systemText"
  | "hidden";

/** Tool categories the activity summary counts; `thinking` never shows a row. */
const ACTIVITY_CATEGORIES = ["read", "bash", "edit", "write", "todo", "subagent", "other"] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export function visibleActivityCounts(
  snapshot: NonNullable<PickySessionMessage["activitySnapshot"]> | undefined,
): Array<{ category: ActivityCategory; count: number }> {
  if (!snapshot) return [];
  return ACTIVITY_CATEGORIES.map((category) => ({ category, count: snapshot[category] ?? 0 })).filter(
    (entry) => entry.count > 0,
  );
}

/** Up to this many seconds the completed turn reads "Completed instantly". */
export const ACTIVITY_INSTANT_MAX_SECONDS = 5;

/**
 * Completed-turn label in the activity summary: "Completed instantly" up to
 * 5 seconds, otherwise "Completed in <duration>" with zero parts left out.
 * Mirrors `PickyActivityDurationFormat.completionText` in PickyActivitySummaryView.swift.
 */
export function activityCompletionText(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  if (total <= ACTIVITY_INSTANT_MAX_SECONDS) return t("hud.activity.summary.completedInstantly");
  const parts: string[] = [];
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) parts.push(t("hud.activity.summary.duration.hours", hours));
  if (minutes > 0) parts.push(t("hud.activity.summary.duration.minutes", minutes));
  if (rest > 0) parts.push(t("hud.activity.summary.duration.seconds", rest));
  return t("hud.activity.summary.completedAfter", parts.join(" "));
}

/**
 * An activity summary's label, timed over the range its tap opens (`activityTurnRanges`), so the duration and the
 * calls cover the same turn. A range with no start (activity before the first request) reads plain "완료".
 */
export function activitySummaryLabel(range: ToolHistoryRange | undefined): string {
  const start = parseTimestamp(range?.start);
  const end = parseTimestamp(range?.end);
  if (start === null || end === null) return t("hud.activity.summary.completed");
  return activityCompletionText((end - start) / 1000);
}

type ActivitySnapshot = NonNullable<PickySessionMessage["activitySnapshot"]>;

export function isTurnBoundary(message: PickySessionMessage): boolean {
  return message.kind === "user_text" || message.kind === "command_receipt";
}

function isActivitySnapshot(message: PickySessionMessage): boolean {
  return message.kind === "agent_activity" && message.activitySnapshot !== undefined;
}

function addSnapshots(left: ActivitySnapshot, right: ActivitySnapshot): ActivitySnapshot {
  return {
    read: left.read + right.read,
    bash: left.bash + right.bash,
    edit: left.edit + right.edit,
    write: left.write + right.write,
    todo: (left.todo ?? 0) + (right.todo ?? 0),
    subagent: (left.subagent ?? 0) + (right.subagent ?? 0),
    thinking: left.thinking + right.thinking,
    other: left.other + right.other,
  };
}

/**
 * One activity summary per turn. A turn can commit several `agent_activity`
 * snapshots with no user message between them: every finished background job
 * (`bash-async-completion`, hidden in the room) wakes the Pickle for another
 * run, and each run commits its own snapshot. The room would otherwise draw a
 * ladder of "N분 동안 완료" rows, all timed from the same user message.
 * The counts are summed into the last snapshot's position, keeping its id and
 * createdAt. Mirrors `PickyTurnGrouper.mergeActivitySnapshots`
 * (Picky/HUD/Conversation/PickyTurnCardView.swift).
 */
export function mergeTurnActivitySnapshots(messages: readonly PickySessionMessage[]): PickySessionMessage[] {
  const lastInTurn = new Map<number, ActivitySnapshot>();
  let pending: { index: number; snapshot: ActivitySnapshot } | null = null;
  const close = () => {
    if (pending) lastInTurn.set(pending.index, pending.snapshot);
    pending = null;
  };
  messages.forEach((message, index) => {
    if (isTurnBoundary(message)) {
      close();
      return;
    }
    if (!isActivitySnapshot(message)) return;
    const snapshot = message.activitySnapshot as ActivitySnapshot;
    pending = { index, snapshot: pending ? addSnapshots(pending.snapshot, snapshot) : snapshot };
  });
  close();

  const output: PickySessionMessage[] = [];
  messages.forEach((message, index) => {
    if (!isActivitySnapshot(message)) {
      output.push(message);
      return;
    }
    const merged = lastInTurn.get(index);
    if (merged) output.push(merged === message.activitySnapshot ? message : { ...message, activitySnapshot: merged });
  });
  return output;
}

export function bubbleKind(message: PickySessionMessage): BubbleKind {
  if (!isBackgroundWorkVisible(message) || isStoppedForMessageNotice(message)) return "hidden";
  switch (message.kind) {
    case "user_text":
    case "command_receipt":
      return "userText";
    case "agent_text":
      return "agentText";
    case "agent_thinking":
      // Thinking never renders in the transcript; the presence line carries it.
      return "hidden";
    case "agent_question":
      return message.question ? "question" : "questionFallback";
    case "agent_error":
      return "error";
    case "agent_activity":
      return visibleActivityCounts(message.activitySnapshot).length > 0 ? "activitySummary" : "hidden";
    case "subagent_invocation":
      // The background work footer owns delegated runs (`isBackgroundWorkVisible` hides them first).
      return "hidden";
    case "system":
      if (message.toolImage) return "toolImage";
      if (isCompactCompletionMessage(message)) return "compactCompletion";
      if (isCompactFailureMessage(message)) return "compactFailure";
      if (message.notifyType) return "notify";
      if (extensionCustomMessagePresentation(message)) return "extensionCustomMessage";
      return "systemText";
  }
}

export const PREVIEW_MAX_LINES = 8;
export const PREVIEW_MAX_CHARACTERS = 500;

/** True when the bubble would visibly cut the text, so it offers "더 보기". */
export function isTruncated(
  text: string,
  maxLines = PREVIEW_MAX_LINES,
  maxCharacters = PREVIEW_MAX_CHARACTERS,
): boolean {
  if (maxLines <= 0 || maxCharacters <= 0) return false;
  if ([...text].length > maxCharacters) return true;
  return text.split("\n").length > maxLines;
}

/** Folded form of a long message: first 8 lines, then 500 characters, then "...". */
export function truncatedMarkdown(
  text: string,
  maxLines = PREVIEW_MAX_LINES,
  maxCharacters = PREVIEW_MAX_CHARACTERS,
): string {
  if (maxLines <= 0 || maxCharacters <= 0) return "...";
  let candidate = text;
  let didTruncate = false;
  const lines = text.split("\n");
  if (lines.length > maxLines) {
    candidate = lines.slice(0, maxLines).join("\n");
    didTruncate = true;
  }
  const characters = [...candidate];
  if (characters.length > maxCharacters) {
    candidate = characters.slice(0, maxCharacters).join("");
    didTruncate = true;
  }
  if (!didTruncate) return text;
  return `${candidate.trim()}...`;
}

/**
 * Pi can reject a prompt it never delivered ("Agent is already processing a
 * prompt"). Resending that text is safe, so the chip offers 다시 시도; every
 * other runtime failure was accepted, so it offers 이어가기 instead.
 */
export function isRecoverableRuntimeRace(errorMessage: string | undefined): boolean {
  if (!errorMessage) return false;
  return errorMessage.toLowerCase().includes("agent is already processing a prompt");
}

/**
 * Whether the failed request never reached the model, so recovery resends it
 * instead of continuing the transcript. A refused sign-in is one: no account
 * could authenticate, so nothing was accepted
 * (`PickyErrorBubbleView.resendsOriginalRequest`).
 */
export function resendsOriginalRequest(message: Pick<PickySessionMessage, "errorMessage" | "presentation">): boolean {
  return isRecoverableRuntimeRace(message.errorMessage) || message.presentation?.code === "providerAuthRequired";
}

export type ErrorRecovery =
  /** Resend the request Pi never accepted. */
  | { kind: "retryLastRequest"; text: string }
  /** Nudge the accepted-but-failed turn forward. */
  | { kind: "continue"; text: string };

/** The text a "이어가기" chip steers with. */
export const CONTINUE_PROMPT_KEY = "hud.error.retry.continuePrompt";

/**
 * The one error that may offer recovery: the newest `agent_error`, and only
 * while the Pickle is still failed. Older errors in the history window are
 * past, and steering a finished or running Pickle with "계속해 줘" is an input
 * the Mac never offers (`PickyConversationListView.retryAction`).
 */
export function recoverableErrorId(
  messages: readonly Pick<PickySessionMessage, "id" | "kind">[],
  status: PickyAgentSession["status"],
): string | undefined {
  if (status !== "failed") return undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.kind === "agent_error") return message.id;
  }
  return undefined;
}

/**
 * What the error bubble's chip sends. A request that never arrived is resent;
 * anything else continues the turn with a short prompt. `null` when there is
 * nothing to resend, which also hides the chip.
 */
export function errorRecovery(
  message: Pick<PickySessionMessage, "errorMessage" | "presentation">,
  lastRequest: PickyAgentSession["lastRequest"],
  continuePrompt: string,
): ErrorRecovery | null {
  if (resendsOriginalRequest(message)) {
    const text = lastRequest?.text.trim();
    return text ? { kind: "retryLastRequest", text } : null;
  }
  return { kind: "continue", text: continuePrompt };
}

/** The chip's label: 다시 시도 when the request is resent, 이어가기 for an accepted failure. */
export function errorRecoveryLabelKey(recovery: ErrorRecovery): string {
  return recovery.kind === "retryLastRequest" ? "hud.error.retry" : "hud.error.continue";
}
