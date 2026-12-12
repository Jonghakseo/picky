/**
 * What the composer says when a message did not go out.
 *
 * Swift source: `PickyComposerSendFailurePolicy.message` (Picky/HUD/Conversation/PickyComposerSender.swift). The gateway's error
 * text is English diagnostics, so the phone chooses its own copy from the code and the daemon's reason code.
 */
import type { RemoteError } from "../../../../src/remote/protocol";
import { VAULT_SCOPE_MAC_ONLY_REASON } from "../../../../src/remote/vault-approval";

export function sendFailureKey(error: Pick<RemoteError, "code" | "reason">): string {
  if (error.code === "macOffline") return "remote.room.composer.macOffline";
  switch (error.reason) {
    case "runtimeRestarting":
      return "hud.composer.sendError.restarting";
    case "runtimeUnavailable":
      return "hud.composer.sendError.unavailable";
    case "workingDirectoryMissing":
      return "hud.workingFolder.missing.title";
    // A timed message needs the delayed-action plugin, which the Mac installs from its composer menu.
    case "delayedActionUnavailable":
      return "remote.room.composer.scheduleUnavailable";
    // The gateway refused "Always allow" on a Vault approval (a card from an older page can still offer it).
    case VAULT_SCOPE_MAC_ONLY_REASON:
      return "remote.room.vault.alwaysRefused";
  }
  // No answer in time: the message may or may not have arrived.
  if (error.code === "timeout") return "hud.composer.sendError.unconfirmed";
  return "remote.room.composer.sendFailed";
}
