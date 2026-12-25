/** What the composer says when a message did not go out (`PickyComposerSendFailurePolicy`, Picky/HUD/Conversation/PickyComposerSender.swift). */
import type { RemoteError } from "@src/remote/protocol";
import { t } from "@ui/i18n";
import { sendFailureKey } from "@ui/room/policy/send-failure";

const NAMED: ReadonlySet<string> = new Set(["runtimeRestarting", "runtimeUnavailable", "workingDirectoryMissing"]);

export function sendFailureText(error: RemoteError, isTimed = false): string {
  const { code, reason, message } = error;
  // The Hub is in front with what is missing; the composer has its words back and says nothing.
  if (reason === "setupNeeded") return "";
  if (reason === "stoppedBeforeDelivery") return t("hud.composer.sendError.stopped");
  // Without an answer nobody knows, and a Host that is away has a sentence of its own.
  if (code === "macOffline" || code === "timeout" || (reason !== undefined && NAMED.has(reason))) return t(sendFailureKey(error));
  // The list of timed messages has the bare reason (PickyComposerScheduledModel.swift), or a sentence for a plugin that is missing.
  if (isTimed) return reason === "delayedActionUnavailable" || message.trim() === "" ? t(sendFailureKey(error)) : message;
  return t("hud.composer.sendError.generic", message);
}

/** `PickyComposerFailedSubmissionRestorePolicy.draft`. */
export function rejoinedDraft(current: string, sent: string): string {
  if (current.trim() === "") return sent;
  return sent.trim() === "" ? current : `${sent}\n\n${current}`;
}

/** What came back stands first, once. */
export const rejoinedFiles = (current: readonly string[], sent: readonly string[]): string[] => [...sent.filter((path) => !current.includes(path)), ...current];
