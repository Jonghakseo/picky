/** "Recommendation changed" (`PickyHubPluginRecommendationCard`). It draws the plugins' own state and decides nothing. */
import type { JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubFitRow } from "../../components/fit";
import { HubInlineStatus } from "../../components/states";
import { statusExplanation, statusLabel, statusTone, type PluginItem } from "../model/item";
import { isInstallingReplacement, isNoticeBusy, noticeAction, noticeActionTitle, noticeAttention, noticeError, noticeHeading, noticeStep, replacementState, type RecommendationNotice } from "../model/recommendation";
import type { PageActions } from "./context";

const Plugin = ({ item, state }: { item: PluginItem; state: string }): JSX.Element => <div class="hp-pair-plugin"><Icon name={item.plugin.icon} size={20} /><div><strong>{item.title}</strong><span>{state}</span></div></div>;

export const NoticeLabel = (): JSX.Element => <div class="hp-notice-label"><Icon name="arrow.triangle.swap" size={16} /><span>{t("hub.plugins.recommendation.label")}</span></div>;

function Message({ notice }: { notice: RecommendationNotice }): JSX.Element | null {
  const error = noticeError(notice);
  if (error !== undefined) return <HubInlineStatus tone="error" message={error} />;
  const blocked = noticeAttention(notice);
  if (blocked) return <HubInlineStatus tone={statusTone(blocked)} message={statusExplanation(blocked)!} />;
  const progress = notice.replacement?.progress ?? notice.current.progress;
  return progress === undefined ? null : <HubInlineStatus tone="neutral" message={progress} />;
}

export function NoticeCard({ notice, actions }: { notice: RecommendationNotice; actions: PageActions }): JSX.Element {
  const { recommendation, current, replacement } = notice;
  const { model } = actions;
  const action = noticeAction(notice);
  const step = noticeStep(notice);
  const press = (): void => {
    if (action === "remove" || action === "retryRemove") actions.askRemoveReplaced(notice);
    else if (action === "review") actions.showPlugin(replacement!);
    else model.installReplacement(recommendation.id);
  };
  return (
    <article class="hb-card hp-notice" data-notice={recommendation.id}>
      <NoticeLabel />
      <div class="hp-notice-text"><h3>{noticeHeading(notice)}</h3><p class="hb-selectable">{t(recommendation.reason)}</p>{step && <p class="hb-selectable">{step}</p>}</div>
      <HubFitRow class="hp-pair">
        <Plugin item={current} state={statusLabel(current)} />
        {replacement && <><span class="hp-pair-arrow"><Icon name="arrow.right" size={16} /><Icon name="arrow.down" size={16} /></span><Plugin item={replacement} state={replacementState(replacement)} /></>}
      </HubFitRow>
      <Message notice={notice} />
      <HubFitRow>
        {action && (
          <HubButton
            title={noticeActionTitle(action, notice)} role={action === "remove" || action === "retryRemove" ? "danger" : action === "review" || action === "busy" ? "secondary" : "primary"} isBusy={action === "busy" || action === "installing"}
            {...(action === "review" ? { label: t("hub.plugins.recommendation.action.review.accessibility", replacement!.title) } : {})} onPress={press}
          />
        )}
        <HubButton title={t("hub.plugins.recommendation.action.keep")} label={t("hub.plugins.recommendation.action.keep.accessibility", current.title)} role="secondary" isEnabled={!isNoticeBusy(notice)} onPress={() => model.keepUsing(recommendation.id)} />
      </HubFitRow>
      {isInstallingReplacement(notice) && <p class="hb-caption hb-tone-tertiary">{t("hub.plugins.recommendation.installing.note")}</p>}
    </article>
  );
}
