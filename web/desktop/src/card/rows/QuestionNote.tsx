/**
 * What stands before the buttons of a question: "No answer in 24 seconds denies it" for a credential (Picky/HUD/Conversation/
 * PickyVaultApprovalViews.swift), and what Return does while the question has the keyboard (`PickyQuestionBubbleView.footer`; rows.css
 * shows and hides it).
 */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { PickyExtensionUiRequest } from "@src/protocol";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";

/** Whole seconds until silence denies, rounded up; 0 when it does not, or did. */
export function secondsLeft({ presentation, createdAt }: Pick<PickyExtensionUiRequest, "presentation" | "createdAt">, now: number): number {
  const { timeoutSeconds } = (presentation?.params ?? {}) as { timeoutSeconds?: number };
  return timeoutSeconds === undefined || createdAt === undefined ? 0 : Math.max(0, Math.ceil((Date.parse(createdAt) + timeoutSeconds * 1_000 - now) / 1_000));
}

export function QuestionNote({ request, action, hasOwnDeadline = false }: { request: PickyExtensionUiRequest; action?: string | undefined; hasOwnDeadline?: boolean | undefined }): JSX.Element {
  const [now, setNow] = useState(Date.now);
  const left = hasOwnDeadline ? 0 : secondsLeft(request, now);
  const runs = left > 0;
  useEffect(() => {
    if (!runs) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [runs]);
  return (
    <>
      {runs ? <span class="q-deadline"><Icon name="timer" size={11} />{t("vault.approval.deadline", left)}</span> : null}
      {action === undefined ? null : <span class="q-return" aria-hidden="true">{`\u21a9 ${action}`}</span>}
    </>
  );
}
