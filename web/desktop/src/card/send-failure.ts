/** What the composer says when a message did not go out (`PickyComposerSendFailurePolicy`, Picky/HUD/Conversation/PickyComposerSender.swift). */
import type { RemoteError } from "@src/remote/protocol";
import { t } from "@ui/i18n";
import { sendFailureKey } from "@ui/room/policy/send-failure";

const NAMED: ReadonlySet<string> = new Set(["runtimeRestarting", "runtimeUnavailable", "workingDirectoryMissing"]);

export function sendFailureText(error: RemoteError): string {
  const { code, reason, message } = error;
  if (reason === "stoppedBeforeDelivery") return t("hud.composer.sendError.stopped");
  // Without an answer nobody knows, and a Host that is away has a sentence of its own.
  if (code === "macOffline" || code === "timeout" || (reason !== undefined && NAMED.has(reason))) return t(sendFailureKey(error));
  return t("hud.composer.sendError.generic", message);
}

/** `PickyComposerFailedSubmissionRestorePolicy.draft`. */
export function rejoinedDraft(current: string, sent: string): string {
  if (current.trim() === "") return sent;
  return sent.trim() === "" ? current : `${sent}\n\n${current}`;
}

/** What came back stands first, once. */
export const rejoinedFiles = (current: readonly string[], sent: readonly string[]): string[] => [...sent.filter((path) => !current.includes(path)), ...current];
