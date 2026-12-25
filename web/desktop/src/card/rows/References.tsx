/** The inbox item a message is about and the `picky://` links at its end, one quiet line each that opens it (PickyMessageReferenceLineView.swift). */
import type { JSX } from "preact";
import type { PickySessionMessage } from "@src/protocol";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import type { ReferenceLink } from "@ui/room/policy/reference-link";
import { referenceShown } from "../references";
import type { RowContext } from "./context";

export function referencesOf(context: RowContext): (props: { message: PickySessionMessage; links: readonly ReferenceLink[]; grouped: boolean }) => JSX.Element | null {
  return function References({ message: { inboxItem }, links, grouped }) {
    const lines = (shown: ReadonlyArray<{ link: string; title?: string }>, isGrouped = false): JSX.Element | null => shown.length === 0 ? null : (
      <div class={`row row--user reference-links${isGrouped ? " is-grouped" : ""}`}>
        <div class="reference-links-body">
          {shown.map(({ link, title }, index) => {
            const reference = referenceShown(link, context.titles, title);
            return reference && (
              <button
                key={index} type="button" class={`inbox-reference-body rf-line is-${reference.status}`} onClick={() => context.openLink(link)}
                {...(title === undefined ? { title: reference.explanation ?? t("hud.messageReference.open", reference.label), "aria-label": t("hud.messageReference.open", reference.label) } : { title: t("hud.inboxReference.open"), "aria-label": t("hud.inboxReference.accessibilityLabel", title) })}
              >
                <Icon name={reference.symbol} size={11} /><span class="inbox-reference-title">{reference.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
    return <>{lines(inboxItem ? [{ link: `picky://inbox/${encodeURIComponent(inboxItem.id)}`, title: inboxItem.title }] : [])}{lines(links.map(({ link }) => ({ link })), grouped)}</>;
  };
}
