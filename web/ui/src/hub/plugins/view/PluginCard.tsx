/** A plugin that can be had (`PickyHubPluginCardView`). */
import type { JSX } from "preact";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubFitRow } from "../../components/fit";
import { HubBadgePill, HubInlineStatus } from "../../components/states";
import { allowsPlainUpdate, canInstall, canRemove, canRemoveDuplicates, messageOf, metaLine, statusExplanation, statusLabel, statusTone, type PluginItem } from "../model/item";
import { IconTile } from "../shared/parts";
import type { PageActions } from "./context";

export function PluginCard({ item, actions }: { item: PluginItem; actions: PageActions }): JSX.Element {
  const { model } = actions;
  const { id, title, isBusy } = item;
  const explanation = statusExplanation(item);
  const message = messageOf(item);
  return (
    <article class="hb-card hp-card" aria-label={title} data-plugin={id}>
      <header><IconTile icon={item.plugin.icon} size={20} tone="action" />{(item.isInstalled || explanation !== undefined) && <HubBadgePill text={statusLabel(item)} />}</header>
      <h3>{title}</h3>
      <p class="hp-card-summary hb-selectable">{item.summary}</p>
      <p class="hp-card-meta hb-cut hb-selectable">{metaLine(item)}</p>
      {explanation !== undefined && <HubInlineStatus tone={statusTone(item)} message={explanation} />}
      {message && <HubInlineStatus tone={message.tone} message={message.text} />}
      <HubFitRow class="hp-card-actions">
        <HubButton title={t("hub.plugins.card.detail")} role="secondary" onPress={() => actions.showPlugin(item)} />
        {canRemoveDuplicates(item) && <HubButton title={t("hub.plugins.duplicate.remove")} label={t("hub.plugins.duplicate.remove.accessibility", title)} role="danger" isBusy={isBusy} onPress={() => void model.removeDuplicates(id)} />}
        {canRemove(item) && allowsPlainUpdate(item) && <HubButton title={t("hub.plugins.card.update")} role="secondary" isBusy={isBusy} onPress={() => void model.update(item)} />}
        {canRemove(item) ? <HubButton title={t("hub.plugins.card.remove")} label={t("hub.connectors.action.accessibility", title, t("hub.plugins.card.remove"))} role="danger" isBusy={isBusy} onPress={() => actions.askRemove(item)} />
          : canInstall(item) && <HubButton title={t("hub.plugins.card.install")} isBusy={isBusy} onPress={() => void model.install(id)} />}
      </HubFitRow>
    </article>
  );
}
