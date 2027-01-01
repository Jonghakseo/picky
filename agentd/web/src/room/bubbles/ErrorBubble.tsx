/**
 * Runtime error bubble.
 * Source: Picky/HUD/Conversation/Bubbles/PickyErrorBubbleView.swift.
 *
 * The chip resends the request Pi never accepted (a runtime race or a refused
 * sign-in), or steers a short continuation prompt when the failure was reported
 * for a request that did arrive. Only the newest error of a failed Pickle offers
 * it. The bubble shows the sentence for the failure's code; the raw error is
 * never drawn here. Only an entry saved before failures had codes still shows its own text.
 */
import type { JSX } from "preact";

import type { PickySessionMessage } from "../../../../src/protocol";
import { Refresh, Warning } from "../icons";
import { t } from "../i18n";
import type { ErrorRecovery } from "../policy/message";
import { errorRecoveryLabelKey } from "../policy/message";
import { localizedPresentationText } from "../policy/presentation-copy";

export interface ErrorBubbleProps {
  message: PickySessionMessage;
  /** `null` hides the chip: nothing is left to retry, or this is not the newest error of a failed Pickle. */
  recovery: ErrorRecovery | null;
  onRecover: (recovery: ErrorRecovery) => void;
  /**
   * This error asks for an AI account and may still be recovered. Connecting one happens in
   * Picky on the Mac, so the bubble says where instead of offering a button.
   */
  connectAccountOnMac?: boolean;
}

export function ErrorBubble({ message, recovery, onRecover, connectAccountOnMac }: ErrorBubbleProps): JSX.Element {
  const title = errorTitle(message.text);
  const detail = localizedPresentationText(message) ?? message.errorMessage;
  return (
    <div class="e-bubble">
      <div class="e-header">
        <Warning />
        <span>{t("hud.error.header")}</span>
      </div>
      {title ? <div class="e-title">{title}</div> : null}
      {detail ? <div class="e-message">{detail}</div> : null}
      {message.errorContext ? <div class="e-context">{message.errorContext}</div> : null}
      {connectAccountOnMac ? <div class="e-context">{t("remote.room.error.connectAccountOnMac")}</div> : null}
      {recovery ? (
        <button class="e-chip" type="button" onClick={() => onRecover(recovery)}>
          <Refresh />
          <span>{t(errorRecoveryLabelKey(recovery))}</span>
        </button>
      ) : null}
    </div>
  );
}

/** "Runtime error" is the header's own wording; repeating it as a title says nothing. */
export function errorTitle(text: string | undefined): string | null {
  const trimmed = text?.trim() ?? "";
  if (trimmed.length === 0) return null;
  if (trimmed.toLowerCase() === "runtime error") return null;
  return trimmed;
}
