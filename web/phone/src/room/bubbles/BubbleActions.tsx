/**
 * The copy, reply, edit and report actions under a tapped bubble.
 *
 * The Mac offers these in a bubble's right-click menu and hover icon
 * (PickyUserBubbleSurfaceView / PickyAgentBubbleSurfaceView); a phone has neither, so the
 * strip opens when the bubble is tapped. It stays in the tab order while closed, so a
 * keyboard reaches it too (the CSS clips it until it is open or focused).
 */
import type { JSX } from "preact";

import { canShareText, shareOut } from "@ui/share-out";
import { useCopyFeedback } from "../copy";
import { t } from "@ui/room/i18n";

export interface BubbleActionsProps {
  /** The row was tapped. */
  open: boolean;
  /** Which edge the bubble hugs. */
  side: "user" | "agent";
  /** The text Copy puts on the clipboard; no Copy when `null`. */
  text: string | null;
  /** Puts the text back in the composer; a user bubble only. */
  onReuseText?: (() => void) | undefined;
  /** Quotes this message in the composer, so the next message replies to it. */
  onReply?: (() => void) | undefined;
  onOpenAsReport?: (() => void) | undefined;
  /** Offers Share (to another app on the phone) with this text, where the browser can share; an agent's reply. */
  shareText?: string | null | undefined;
}

export function BubbleActions({ open, side, text, onReuseText, onReply, onOpenAsReport, shareText }: BubbleActionsProps): JSX.Element | null {
  const { copied, copy } = useCopyFeedback();
  // Most computer browsers cannot share: the button is not drawn there.
  const share = shareText && canShareText() ? shareText : null;
  if (text === null && !onReuseText && !onReply && !onOpenAsReport && share === null) return null;

  return (
    <div class={`bubble-actions bubble-actions--${side}${open ? " is-open" : ""}`}>
      {text !== null ? (
        <button type="button" class="bubble-action" onClick={() => copy(text)}>
          {copied ? t("hud.report.copied") : t("hud.extensionMessage.copy")}
        </button>
      ) : null}
      {onReply ? (
        <button type="button" class="bubble-action" onClick={onReply}>
          {t("hud.message.reply")}
        </button>
      ) : null}
      {share !== null ? (
        <button type="button" class="bubble-action" onClick={() => void shareOut({ text: share })}>
          {t("remote.share")}
        </button>
      ) : null}
      {onReuseText ? (
        <button type="button" class="bubble-action" onClick={onReuseText}>
          {t("hud.message.editInComposer")}
        </button>
      ) : null}
      {onOpenAsReport ? (
        <button type="button" class="bubble-action" onClick={onOpenAsReport}>
          {t("hud.extensionMessage.openAsReport")}
        </button>
      ) : null}
    </div>
  );
}
