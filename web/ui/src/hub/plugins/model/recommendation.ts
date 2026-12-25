/** Advice to people who have a retired plugin (`PickyPluginRecommendation`). */
import type { PluginItem } from "./item";
import type { PluginAdvice, PluginHost, Recommendation } from "./catalog";
import { statusExplanation, statusLabel } from "./item";
import { t } from "../../../i18n";

export interface RecommendationNotice extends Pick<PluginAdvice, "isKept" | "canInstallReplacement" | "canRemoveCurrent"> {
  recommendation: Recommendation;
  current: PluginItem;
  /** Takes over the job. Without one, Picky does it itself and there is nothing to install. */
  replacement?: PluginItem;
}

/** All advice for what the user has, in the Host's order. The page shows what was not kept; a plugin's details show all. */
export function notices({ catalog, states }: PluginHost, items: readonly PluginItem[]): RecommendationNotice[] {
  const find = (id: string | undefined): PluginItem | undefined => items.find((item) => item.id === id);
  return (states?.advice ?? []).flatMap(({ id, ...advice }) => {
    const recommendation = catalog?.recommendations.find((other) => other.id === id);
    const [current, replacement] = [find(recommendation?.plugin), find(recommendation?.replacement)];
    return recommendation && current ? [{ ...advice, recommendation, current, ...(replacement ? { replacement } : {}) }] : [];
  });
}
export const noticeFor = (host: PluginHost, items: readonly PluginItem[], plugin: string): RecommendationNotice | undefined => notices(host, items).find(({ current }) => current.id === plugin);

export const isNoticeBusy = ({ current, replacement }: RecommendationNotice): boolean => current.isBusy || replacement?.isBusy === true;
/** Another busy combination is only "Working...": the page cannot name the action. */
export const isInstallingReplacement = ({ current, replacement }: RecommendationNotice): boolean => Boolean(replacement?.isBusy && !replacement.isInstalled && !current.isBusy);
export const replacementState = (replacement: PluginItem): string => (replacement.canInstall ? t("hub.plugins.recommendation.pair.recommended") : statusLabel(replacement));

export type NoticeAction = "busy" | "installing" | "install" | "retryInstall" | "remove" | "retryRemove" | "review";

export function noticeAction(notice: RecommendationNotice): NoticeAction | undefined {
  const { current, replacement } = notice;
  if (isInstallingReplacement(notice)) return "installing";
  if (isNoticeBusy(notice)) return "busy";
  if (notice.canRemoveCurrent) return current.error === undefined ? "remove" : "retryRemove";
  if (!replacement) return undefined;
  if (notice.canInstallReplacement) return replacement.error === undefined ? "install" : "retryInstall";
  return "review";
}

export function noticeActionTitle(action: NoticeAction, { current, replacement }: RecommendationNotice): string {
  const next = replacement?.title ?? "";
  switch (action) {
    case "busy": return t("hub.plugins.recommendation.action.busy");
    case "installing": return t("hub.plugins.recommendation.action.installing", next);
    case "install": return t("hub.plugins.recommendation.action.install", next);
    case "retryInstall": return t("hub.plugins.recommendation.action.retryInstall", next);
    case "remove": return t("hub.plugins.recommendation.action.remove", current.title);
    case "retryRemove": return t("hub.plugins.recommendation.action.retryRemove", current.title);
    case "review": return t("hub.plugins.recommendation.action.review");
  }
}

export function noticeHeading(notice: RecommendationNotice): string {
  const { current, replacement } = notice;
  return replacement && !notice.canRemoveCurrent ? t("hub.plugins.recommendation.heading.recommend", current.title, replacement.title) : t("hub.plugins.recommendation.heading.ready", current.title);
}

export function noticeStep(notice: RecommendationNotice): string | undefined {
  const { replacement } = notice;
  if (!replacement) return undefined;
  if (notice.canRemoveCurrent) return t("hub.plugins.recommendation.step.ready", replacement.title);
  return !replacement.isInstalled && replacement.canInstall ? t("hub.plugins.recommendation.step.install", replacement.title) : undefined;
}

/** A replacement that is blocked shows its real state instead of a button that would do nothing. */
export function noticeAttention(notice: RecommendationNotice): PluginItem | undefined {
  if (isNoticeBusy(notice) || notice.canInstallReplacement || notice.canRemoveCurrent) return undefined;
  return [notice.replacement, notice.current].find((item) => item && statusExplanation(item) !== undefined);
}
export const noticeError = ({ current, replacement }: RecommendationNotice): string | undefined => current.error ?? replacement?.error;
