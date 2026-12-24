/**
 * The context usage details with the "compact" action, opened from the header's usage chip.
 *
 * Source: `PickyHeaderContextCompactionPopoverView` and `PickyHeaderContextUsageDisplay`
 * (Picky/HUD/Conversation/PickyConversationHeaderView.swift). The Mac's plan-limit section is left out: the phone has no
 * usage-limits store.
 */
import type { CSSProperties, JSX } from "preact";

import { useDialog } from "@ui/use-dialog";
import { stopInsideMenu } from "./composer/sheet-anchor";
import { contextBandClass, contextLabel } from "./Header";
import { locale, t } from "@ui/room/i18n";
import type { CompactionState, ContextUsageDetail } from "@ui/room/policy/compaction";

export interface ContextUsageSheetProps {
  usage: ContextUsageDetail;
  state: CompactionState;
  onCompact: () => void;
  onDismiss: () => void;
}

export function ContextUsageSheet({ usage, state, onCompact, onDismiss }: ContextUsageSheetProps): JSX.Element {
  const dialog = useDialog<HTMLDivElement>({ onDismiss });
  const label = contextLabel(usage.percent);
  const numbers = (value: number): string => value.toLocaleString(locale());
  const detail =
    usage.percent === null
      ? t("hud.conversation.meta.context.unknown")
      : usage.tokens !== undefined
        ? t("hud.conversation.meta.context.tooltip.tokens", numbers(usage.tokens), numbers(usage.contextWindow), usage.percent)
        : t("hud.conversation.meta.context.tooltip.percent", usage.percent, numbers(usage.contextWindow));
  return (
    <div class="sheet-backdrop is-top" onClick={onDismiss}>
      <div class="room-menu-anchor" onClick={stopInsideMenu}>
        <div class={`room-menu usage-sheet ${contextBandClass(usage.percent)}`} role="dialog" aria-modal="true" aria-label={t("hud.contextCompaction.title")} ref={dialog}>
          <div class="usage-head">
            <span class="usage-title">{t("hud.contextCompaction.title")}</span>
            <span class="usage-percent">{label}</span>
          </div>
          <span class="usage-bar" aria-hidden="true">
            <span class="usage-fill" style={{ width: usage.percent === null ? "0%" : label } as CSSProperties} />
          </span>
          <p class="usage-detail">{detail}</p>
          <p class="usage-description">{t("hud.contextCompaction.description")}</p>
          {state === "compacting" ? (
            <div class="usage-action is-progress" role="status">
              <span class="recovery-spinner" aria-hidden="true" />
              <span>{t("hud.compact.running")}</span>
            </div>
          ) : state === "available" ? (
            <div class="usage-action">
              <button class="q-btn is-primary" type="button" onClick={onCompact}>
                {t("hud.contextCompaction.action")}
              </button>
            </div>
          ) : (
            <p class="usage-unavailable">{t("hud.contextCompaction.unavailable")}</p>
          )}
        </div>
      </div>
    </div>
  );
}
