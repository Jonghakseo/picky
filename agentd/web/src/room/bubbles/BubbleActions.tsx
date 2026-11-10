/**
 * The copy, edit and report actions under a tapped bubble.
 *
 * The Mac offers these in a bubble's right-click menu and hover icon
 * (PickyUserBubbleSurfaceView / PickyAgentBubbleSurfaceView); a phone has neither, so the
 * strip opens when the bubble is tapped. It stays in the tab order while closed, so a
 * keyboard reaches it too (the CSS clips it until it is open or focused).
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";

import { t } from "../i18n";

export interface BubbleActionsProps {
  /** The row was tapped. */
  open: boolean;
  /** Which edge the bubble hugs. */
  side: "user" | "agent";
  /** The text Copy puts on the clipboard; no Copy when `null`. */
  text: string | null;
  /** Puts the text back in the composer; a user bubble only. */
  onReuseText?: (() => void) | undefined;
  onOpenAsReport?: (() => void) | undefined;
}

export function BubbleActions({ open, side, text, onReuseText, onOpenAsReport }: BubbleActionsProps): JSX.Element | null {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  if (text === null && !onReuseText && !onOpenAsReport) return null;

  function copy(): void {
    if (text === null) return;
    // A page without clipboard access (or a refused write) just does nothing; there is no
    // other place to put the text, and an error here would only get in the way.
    try {
      void navigator.clipboard
        ?.writeText(text)
        .then(() => {
          setCopied(true);
          if (timer.current !== null) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1500);
        })
        .catch(() => undefined);
    } catch {
      // Same as a refused write.
    }
  }

  return (
    <div class={`bubble-actions bubble-actions--${side}${open ? " is-open" : ""}`}>
      {text !== null ? (
        <button type="button" class="bubble-action" onClick={copy}>
          {copied ? t("hud.report.copied") : t("hud.extensionMessage.copy")}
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
