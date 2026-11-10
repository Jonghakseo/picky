/**
 * Context compaction from the header: when the "compact" action is available, which message it sends, and how the usage reads.
 *
 * Swift sources: `PickyHeaderContextCompactionPresentation` and `PickyHeaderContextUsageDisplay`
 * (Picky/HUD/Conversation/PickyConversationHeaderView.swift), `PickySessionDockProjection.canRequestDockCompaction`
 * (Picky/Sessions/Projection/PickySessionDockStore.swift) and `PickySessionViewModel.requestCompaction`.
 */
import type { SessionStatus } from "../../../../src/protocol";

export type CompactionState = "available" | "unavailable" | "compacting";

/** The dock's own wording check: a running Pickle whose summary says it is compacting. */
export function compactionState(status: SessionStatus, lastSummary: string | undefined): CompactionState {
  if (status === "running" && (lastSummary ?? "").toLowerCase().includes("compacting")) return "compacting";
  switch (status) {
    case "completed":
    case "blocked":
    case "failed":
    case "cancelled":
      return "available";
    case "queued":
    case "running":
    case "waiting_for_input":
      return "unavailable";
  }
}

/**
 * `/compact` goes through `steer` for a failed or cancelled Pickle and `followUp` for a finished or blocked one, as the Mac's
 * `requestCompaction` does. Null while the Pickle is busy or already compacting: nothing is sent.
 */
export function compactionSendKind(status: SessionStatus, lastSummary: string | undefined): "steer" | "followUp" | null {
  if (compactionState(status, lastSummary) !== "available") return null;
  return status === "failed" || status === "cancelled" ? "steer" : "followUp";
}

export interface ContextUsageValue {
  tokens?: number | null;
  contextWindow: number;
  percent: number | null;
}

export interface ContextUsageDetail {
  /** Null when the usage is unknown right after a compaction. */
  percent: number | null;
  /** Tokens in use; absent when the model has not reported them. */
  tokens?: number;
  contextWindow: number;
}

export function contextUsageDetail(usage: ContextUsageValue): ContextUsageDetail {
  const percent = usage.percent === null ? null : Math.round(Math.max(0, Math.min(100, usage.percent)));
  return {
    percent,
    ...(typeof usage.tokens === "number" ? { tokens: usage.tokens } : {}),
    contextWindow: usage.contextWindow,
  };
}
