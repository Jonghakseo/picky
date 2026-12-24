/** What stands in the place of the list and the detail when there is nothing to list (`PickyHubInboxEmptyState`). */
import type { JSX } from "preact";
import type { InboxItemSummary } from "@src/domain/inbox";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { useHub } from "../components/environment";
import { rowTime, type EmptyKind } from "./presentation";

const LOOK: Record<EmptyKind["kind"], { icon: SymbolName; titleKey: string; messageKey?: string }> = {
  inbox: { icon: "envelope", titleKey: "hub.inbox.empty.title", messageKey: "hub.inbox.empty.message" },
  remaining: { icon: "checkmark", titleKey: "hub.inbox.empty.remaining.title", messageKey: "hub.inbox.empty.remaining.message" },
  // The card below already says what comes next.
  remainingWithNext: { icon: "checkmark", titleKey: "hub.inbox.empty.remaining.title" },
  scheduled: { icon: "clock", titleKey: "hub.inbox.empty.scheduled.title", messageKey: "hub.inbox.empty.scheduled.message" },
  done: { icon: "tray", titleKey: "hub.inbox.empty.done.title", messageKey: "hub.inbox.empty.done.message" },
};

export function InboxEmptyState({ empty, now, onOpenNext }: { empty: EmptyKind; now: number; onOpenNext: (item: InboxItemSummary) => void }): JSX.Element {
  const { mainAgentName } = useHub();
  const { icon, titleKey, messageKey } = LOOK[empty.kind];
  const next = empty.kind === "remainingWithNext" ? empty.next : undefined;
  return (
    <section class="hb-card hin-empty">
      <span class="hb-empty-mark"><Icon name={icon} size={26} /></span>
      <h2>{t(titleKey)}</h2>
      {messageKey !== undefined && <p>{t(messageKey, mainAgentName)}</p>}
      {next && (
        <button type="button" class="hb-card hin-next hb-focus" aria-label={t("hub.inbox.empty.next.accessibility", next.title, rowTime(next, now))} onClick={() => onOpenNext(next)}>
          <span><Icon name="clock" size={15} /></span>
          <span><em>{t("hub.inbox.empty.next.label", rowTime(next, now))}</em><strong>{next.title}</strong></span>
          <Icon name="chevron.right" size={12} />
        </button>
      )}
      {/* An example of what to say. It is words, not a button. */}
      {!next && empty.kind !== "done" && <div class="hin-examples"><h3>{t("hub.connectors.examples.title.connected")}</h3><p class="hb-selectable">{"\u201c"}{t("hub.inbox.empty.example.weekly")}{"\u201d"}</p></div>}
    </section>
  );
}
