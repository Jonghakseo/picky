/**
 * The live card the Picky room shows for a Pickle it handed work to
 * (`Picky/Hub/Conversation/PickyHubPickleCardModel.swift`, `PickyHubPickleCardView.swift`).
 *
 * Nothing here is invented: the card reads the Pickle's room-list entry, and until the list has that room it says
 * it cannot tell. It does not pick a "result". The room's preview is the newest thing said in that conversation,
 * so the card shows it for ended or stuck work only and opens the Pickle itself for the rest. The Mac's
 * completion-notification row is not carried over: the phone has its own push settings.
 */
import type { RemoteMainDelegation, RemoteRoom, RemoteRoomStatus } from "../../../../src/remote/protocol";

export type PickleCardPhase = "unavailable" | "queued" | "running" | "waiting" | "blocked" | "completed" | "failed" | "cancelled";

export interface PickleCardModel {
  phase: PickleCardPhase;
  title: string;
  /** The Pickle's newest line, for completed, failed, or blocked work only. */
  summary?: string;
  /** Whether the Pickle is still on the Mac, so "Open Pickle" can reach it. */
  canOpen: boolean;
}

/** The Pickle an answered "hand this to a Pickle?" question created, once it exists. */
export function pickleCardSessionId(decision: RemoteMainDelegation): string | undefined {
  return decision.state === "pickle" && decision.pickle?.state === "created" ? decision.pickle.sessionId : undefined;
}

function phaseOf(status: RemoteRoomStatus): Exclude<PickleCardPhase, "unavailable"> {
  switch (status) {
    case "running":
      return "running";
    case "waiting_for_input":
      return "waiting";
    case "blocked":
      return "blocked";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    // `idle` is the Picky room between turns; a Pickle is never idle.
    case "queued":
    case "idle":
      return "queued";
  }
}

export function pickleCardModel(room: RemoteRoom | undefined, fallbackTitle: string): PickleCardModel {
  if (!room) return { phase: "unavailable", title: fallbackTitle, canOpen: false };
  const phase = phaseOf(room.status);
  const title = room.title.trim();
  const summary = room.preview?.trim();
  const showsSummary = phase === "completed" || phase === "failed" || phase === "blocked";
  return {
    phase,
    title: title.length > 0 ? title : fallbackTitle,
    ...(showsSummary && summary ? { summary } : {}),
    canOpen: true,
  };
}

/** The dock's own status words, so a card and its dock entry never disagree. */
export const PICKLE_CARD_STATUS_KEY: Record<PickleCardPhase, string> = {
  unavailable: "hub.pickleCard.status.unavailable",
  queued: "hud.conversation.status.queued",
  running: "hud.conversation.status.running",
  waiting: "hud.conversation.status.waiting",
  blocked: "hud.conversation.status.blocked",
  completed: "hud.conversation.status.completed",
  failed: "hud.conversation.status.failed",
  cancelled: "hud.conversation.status.cancelled",
};

export const PICKLE_CARD_DETAIL_KEY: Record<PickleCardPhase, string> = {
  unavailable: "hub.pickleCard.detail.unavailable",
  queued: "hub.pickleCard.detail.running",
  running: "hub.pickleCard.detail.running",
  waiting: "hub.pickleCard.detail.waiting",
  blocked: "hub.pickleCard.detail.blocked",
  completed: "hub.pickleCard.detail.completed",
  failed: "hub.pickleCard.detail.failed",
  cancelled: "hub.pickleCard.detail.cancelled",
};

/** Work that waits on the user draws the eye to "Open Pickle", as does a finished result. */
export function pickleCardOpensPrimary(phase: PickleCardPhase): boolean {
  return phase === "completed" || phase === "waiting" || phase === "blocked";
}
