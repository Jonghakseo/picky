/** Details of a catalog plugin (`PickyHubPluginDetailDialog`). It reads the model at every drawing, so it follows what happens meanwhile. */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, Spinner } from "../../components/buttons";
import { HubFitRow } from "../../components/fit";
import { HubBadgePill, HubInlineStatus } from "../../components/states";
import { HubModalHeader } from "../../components/modal";
import { allowsPlainUpdate, canInstall, canRemove, canRemoveDuplicates, metaLine, statusExplanation, statusLabel, statusTone, type PluginItem } from "../model/item";
import { canInstallReplacement, isInstallingReplacement, noticeFor, replacementState, type RecommendationNotice } from "../model/recommendation";
import type { PluginsModel } from "../model/store";
import { NoticeLabel } from "./NoticeCard";

/** Stays after "Keep using" hid the card, so the reason is never lost. */
function Advice({ notice, model }: { notice: RecommendationNotice; model: PluginsModel }): JSX.Element {
  const { recommendation, replacement } = notice;
  const explanation = replacement && statusExplanation(replacement);
  return (
    <section class="hp-advice">
      <NoticeLabel />
      <p class="hb-selectable">{t(recommendation.reason)}</p>
      {replacement && (
        <>
          <div class="hp-advice-plugin"><Icon name={replacement.plugin.icon} size={16} /><strong>{replacement.title}</strong><HubBadgePill text={replacementState(replacement)} /></div>
          <p class="hb-caption hb-tone-tertiary hb-selectable">{replacement.summary}</p>
          {replacement.error !== undefined ? <HubInlineStatus tone="error" message={replacement.error} /> : explanation !== undefined && <HubInlineStatus tone={statusTone(replacement)} message={explanation} />}
          {isInstallingReplacement(notice) ? <div><HubButton title={t("hub.plugins.recommendation.action.installing", replacement.title)} role="secondary" isBusy onPress={() => undefined} /></div>
            : canInstallReplacement(notice) && <div><HubButton title={t("hub.plugins.recommendation.action.install", replacement.title)} role="secondary" onPress={() => model.installReplacement(recommendation.id)} /></div>}
        </>
      )}
    </section>
  );
}

export function PluginDialog({ opened, model, onClose }: { opened: PluginItem; model: PluginsModel; onClose: () => void }): JSX.Element {
  const [isAsking, setAsking] = useState(false);
  const item = model.item(opened.id) ?? opened;
  const { id, title, isBusy } = item;
  const notice = noticeFor(model.items.value, id);
  const explanation = statusExplanation(item);
  const remove = (): void => {
    setAsking(false);
    void model.remove(id);
  };
  const isRemovable = canRemove(item);
  return (
    <div class="hp-dialog">
      <HubModalHeader title={title} meta={metaLine(item)} onClose={onClose} />
      <p class="hp-dialog-text hb-selectable">{item.summary}</p>
      {item.plugin.useCases.length > 0 && <><h3>{t("hub.plugins.detail.useCases")}</h3><ul class="hb-selectable">{item.plugin.useCases.map((useCase) => <li key={useCase}>{t(useCase)}</li>)}</ul></>}
      {item.plugin.setup && <><h3>{t("hub.plugins.detail.setup")}</h3><p class="hp-dialog-small hb-selectable">{t(item.plugin.setup)}</p></>}
      {notice && <Advice notice={notice} model={model} />}
      <div class="hp-dialog-state"><HubBadgePill text={statusLabel(item)} />{isBusy && <Spinner size={16} label={t("hub.plugins.detail.actionInProgress")} />}</div>
      {explanation !== undefined && <HubInlineStatus tone={statusTone(item)} message={explanation} />}
      {item.error !== undefined && <HubInlineStatus tone="error" message={item.error} />}
      {isAsking && isRemovable && (
        <HubFitRow class="hp-ask">
          <strong>{t("hub.plugins.detail.remove.prompt")}</strong>
          <span class="hp-buttons"><HubButton title={t("common.cancel")} role="secondary" onPress={() => setAsking(false)} /><HubButton title={t("hub.plugins.detail.remove")} role="danger" isBusy={isBusy} onPress={remove} /></span>
        </HubFitRow>
      )}
      <HubFitRow class="hp-dialog-foot">
        <HubButton title={t("hub.plugins.detail.done")} role="secondary" onPress={onClose} />
        {canRemoveDuplicates(item) && <HubButton title={t("hub.plugins.duplicate.remove")} label={t("hub.plugins.duplicate.remove.accessibility", title)} role="danger" isBusy={isBusy} onPress={() => void model.removeDuplicates(id)} />}
        {allowsPlainUpdate(item) && <HubButton title={t("hub.plugins.card.update")} role="secondary" isBusy={isBusy} onPress={() => void model.update(item)} />}
        {isRemovable ? <HubButton title={isAsking ? t("hub.plugins.detail.confirmRemove") : t("hub.plugins.detail.remove")} role="danger" isBusy={isBusy} onPress={() => (isAsking ? remove() : setAsking(true))} />
          : canInstall(item) && <HubButton title={t("hub.plugins.detail.install")} isBusy={isBusy} onPress={() => void model.install(id)} />}
      </HubFitRow>
    </div>
  );
}
