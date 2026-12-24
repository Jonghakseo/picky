/** Advice to people who have a retired plugin (`PickyPluginRecommendation`). */
import type { PluginItem } from "./item";
import { canInstall, canRemove, statusExplanation, statusLabel } from "./item";
import { t } from "../../../i18n";

export interface Recommendation {
  /** Names a decision, not a release: keeping the plugin hides this one only. */
  id: string;
  plugin: string;
  /** Takes over the job. Without one, Picky does it itself and there is nothing to install. */
  replacement?: string;
  reason: string;
}

export const RECOMMENDATIONS: readonly Recommendation[] = [
  { id: "generative-ui-to-excalidraw-v1", plugin: "generative-ui", replacement: "excalidraw", reason: "hub.plugins.recommendation.generativeUI.reason" },
  { id: "chrome-cdp-to-picky-chrome-v1", plugin: "chrome-cdp", replacement: "picky-chrome", reason: "hub.plugins.recommendation.chromeCDP.reason" },
  { id: "ask-user-question-builtin-v1", plugin: "ask-user-question", reason: "hub.plugins.recommendation.builtIn.askUserQuestion.reason" },
  { id: "enhanced-bash-builtin-v1", plugin: "enhanced-bash", reason: "hub.plugins.recommendation.builtIn.enhancedBash.reason" },
  { id: "bash-async-builtin-v1", plugin: "bash-async", reason: "hub.plugins.recommendation.builtIn.bashAsync.reason" },
  { id: "subagent-builtin-v1", plugin: "subagent", reason: "hub.plugins.recommendation.builtIn.subagent.reason" },
  { id: "auto-name-builtin-v1", plugin: "auto-name", reason: "hub.plugins.recommendation.builtIn.autoName.reason" },
  { id: "memory-layer-builtin-v1", plugin: "memory-layer", reason: "hub.plugins.recommendation.builtIn.memoryLayer.reason" },
];

export interface RecommendationNotice {
  recommendation: Recommendation;
  current: PluginItem;
  replacement?: PluginItem;
}

export function noticeFor(items: readonly PluginItem[], pluginId: string): RecommendationNotice | undefined {
  const recommendation = RECOMMENDATIONS.find(({ plugin }) => plugin === pluginId);
  const current = items.find(({ id }) => id === pluginId);
  if (!recommendation || !current || !(current.isInstalled || current.isBusy || current.error !== undefined)) return undefined;
  if (recommendation.replacement === undefined) return { recommendation, current };
  const replacement = items.find(({ id }) => id === recommendation.replacement);
  return replacement && { recommendation, current, replacement };
}

export const notices = (items: readonly PluginItem[], kept: ReadonlySet<string>): RecommendationNotice[] =>
  RECOMMENDATIONS.flatMap(({ id, plugin }) => (kept.has(id) ? [] : (noticeFor(items, plugin) ?? [])));

export const isNoticeBusy = ({ current, replacement }: RecommendationNotice): boolean => current.isBusy || replacement?.isBusy === true;
export const canInstallReplacement = (notice: RecommendationNotice): boolean => Boolean(notice.replacement && notice.current.isInstalled && !isNoticeBusy(notice) && canInstall(notice.replacement));
/** The old plugin goes only once its replacement is there and healthy. */
export function canRemoveCurrent(notice: RecommendationNotice): boolean {
  const { current, replacement } = notice;
  if (!canRemove(current) || isNoticeBusy(notice)) return false;
  return !replacement || (replacement.isInstalled && replacement.error === undefined && replacement.conflicts.length === 0);
}
/** Another busy combination is only "Working...": the page cannot name the action. */
export const isInstallingReplacement = ({ current, replacement }: RecommendationNotice): boolean => Boolean(replacement?.isBusy && !replacement.isInstalled && !current.isBusy);
export const replacementState = (replacement: PluginItem): string => (canInstall(replacement) ? t("hub.plugins.recommendation.pair.recommended") : statusLabel(replacement));

export type NoticeAction = "busy" | "installing" | "install" | "retryInstall" | "remove" | "retryRemove" | "review";

export function noticeAction(notice: RecommendationNotice): NoticeAction | undefined {
  const { current, replacement } = notice;
  if (isInstallingReplacement(notice)) return "installing";
  if (isNoticeBusy(notice)) return "busy";
  if (canRemoveCurrent(notice)) return current.error === undefined ? "remove" : "retryRemove";
  if (!replacement) return undefined;
  if (canInstallReplacement(notice)) return replacement.error === undefined ? "install" : "retryInstall";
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
  return replacement && !canRemoveCurrent(notice) ? t("hub.plugins.recommendation.heading.recommend", current.title, replacement.title) : t("hub.plugins.recommendation.heading.ready", current.title);
}

export function noticeStep(notice: RecommendationNotice): string | undefined {
  const { replacement } = notice;
  if (!replacement) return undefined;
  if (canRemoveCurrent(notice)) return t("hub.plugins.recommendation.step.ready", replacement.title);
  return !replacement.isInstalled && canInstall(replacement) ? t("hub.plugins.recommendation.step.install", replacement.title) : undefined;
}

/** A replacement that is blocked shows its real state instead of a button that would do nothing. */
export function noticeAttention(notice: RecommendationNotice): PluginItem | undefined {
  if (isNoticeBusy(notice) || canInstallReplacement(notice) || canRemoveCurrent(notice)) return undefined;
  return [notice.replacement, notice.current].find((item) => item && statusExplanation(item) !== undefined);
}
export const noticeError = ({ current, replacement }: RecommendationNotice): string | undefined => current.error ?? replacement?.error;
