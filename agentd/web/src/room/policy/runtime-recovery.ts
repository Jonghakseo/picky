/**
 * What the room says about an automatic runtime restart.
 *
 * Swift source: `PickyRuntimeRecoveryBannerPresentation` (Picky/HUD/Conversation/PickyRuntimeRecoveryBanner.swift).
 * Restarting and restarted only inform; the one action is duplicating a Pickle whose runtime could not be restarted.
 */
import type { PickyRuntimeRecovery } from "../../../../src/protocol";

export type RecoveryTone = "progress" | "notice" | "warning";

export interface RecoveryBanner {
  titleKey: string;
  detailKey?: string;
  tone: RecoveryTone;
  dismissible: boolean;
  offersDuplicate: boolean;
}

/**
 * `dismissedUpdate` is the recovery timestamp the user closed, so a later restart shows again.
 * `canDuplicate` is whether the Pickle has a Pi session file to copy from.
 */
export function recoveryBanner(
  recovery: PickyRuntimeRecovery | undefined,
  dismissedUpdate: string | undefined,
  canDuplicate: boolean,
): RecoveryBanner | null {
  if (!recovery) return null;
  switch (recovery.phase) {
    case "restarting":
      return { titleKey: "hud.runtimeRecovery.restarting.title", tone: "progress", dismissible: false, offersDuplicate: false };
    case "restarted":
      if (dismissedUpdate === recovery.updatedAt) return null;
      return {
        titleKey: "hud.runtimeRecovery.restarted.title",
        detailKey: "hud.runtimeRecovery.restarted.body",
        tone: "notice",
        dismissible: true,
        offersDuplicate: false,
      };
    case "failed":
      return {
        titleKey: "hud.runtimeRecovery.failed.title",
        detailKey: canDuplicate ? "hud.runtimeRecovery.failed.body" : "hud.runtimeRecovery.failed.bodyNoDuplicate",
        tone: "warning",
        dismissible: false,
        offersDuplicate: canDuplicate,
      };
  }
}
