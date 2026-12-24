/** Which model does what (`PickyModelBundle`, `PickyMainAgentSettingsContent`). */
import type { CoreSettingsPatch, CoreSettingsValues } from "@src/features/core-settings/schema";
import { t } from "../../../i18n";
import type { MenuOption } from "../../components/menus";

export type ThinkingLevel = CoreSettingsValues["mainAgent.thinkingLevel"];
export type PickleThinkingLevel = CoreSettingsValues["pickleAgent.thinkingLevel"];
export type TaskPresets = CoreSettingsValues["mainAgent.taskModelPresets"];
export const TIERS = ["fast", "balanced", "powerful"] as const;
export type Tier = (typeof TIERS)[number];

export interface ModelOption {
  /** `provider/id`. */
  pattern: string;
  name: string;
  /** Absent from an older daemon. */
  supportsFastMode?: boolean;
}
/** What each Task level runs on while nothing is chosen for it, the model as `provider/id`. */
export type AutomaticTaskModels = Partial<Record<Tier, { model: string; thinking?: ThinkingLevel }>>;

export const thinkingTitle = (level: PickleThinkingLevel): string => ({
  automatic: t("enum.thinking.pickleAuto"), off: t("enum.thinking.off"), minimal: t("enum.thinking.minimal"), low: t("enum.thinking.low"),
  medium: t("enum.thinking.medium"), high: t("enum.thinking.high"), xhigh: t("enum.thinking.xhigh"), max: t("enum.thinking.max"),
})[level];
export const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

// MARK: Presets

type BundleChoices = Pick<CoreSettingsValues, "mainAgent.model" | "mainAgent.thinkingLevel" | "pickleAgent.model" | "pickleAgent.thinkingLevel" | "mainAgent.taskModelPresets" | "meetingNotes.model">;
export const BUNDLES = ["automatic", "claudeSubscription", "openAISubscription"] as const;
export type Bundle = (typeof BUNDLES)[number] | "custom";

/** `provider/id`, as every model menu names a model. */
const patternOf = (model: { provider: string; id: string } | undefined): string => (model ? `${model.provider}/${model.id}` : "");
function modelOf(pattern: string): { provider: string; id: string } | undefined {
  const at = pattern.indexOf("/");
  return at > 0 && at < pattern.length - 1 ? { provider: pattern.slice(0, at), id: pattern.slice(at + 1) } : undefined;
}

function subscription(provider: string, strong: string, fast: string): BundleChoices {
  const [main, quick] = [`${provider}/${strong}`, `${provider}/${fast}`];
  const [strongModel, fastModel] = [{ provider, id: strong }, { provider, id: fast }];
  return {
    "mainAgent.model": main,
    "mainAgent.thinkingLevel": "off",
    "pickleAgent.model": main,
    "pickleAgent.thinkingLevel": "medium",
    "mainAgent.taskModelPresets": { fast: { model: fastModel, thinking: "high" }, balanced: { model: strongModel, thinking: "medium" }, powerful: { model: strongModel, thinking: "high" } },
    "meetingNotes.model": quick,
  };
}

const BUNDLE_CHOICES: Record<(typeof BUNDLES)[number], BundleChoices> = {
  automatic: { "mainAgent.model": "", "mainAgent.thinkingLevel": "off", "pickleAgent.model": "", "pickleAgent.thinkingLevel": "automatic", "mainAgent.taskModelPresets": {}, "meetingNotes.model": "" },
  claudeSubscription: subscription("anthropic", "claude-opus-5-6", "claude-haiku-5-5"),
  openAISubscription: subscription("openai-codex", "gpt-6.3-astra", "gpt-6-luna"),
};

export const tierModel = (presets: TaskPresets, tier: Tier): string => patternOf(presets[tier]?.model);

/** The same choices always read the same. An unset meeting notes model runs the fast level's, so it counts as that one. */
function comparable(choices: BundleChoices): string {
  const presets = choices["mainAgent.taskModelPresets"];
  return JSON.stringify([
    choices["mainAgent.model"].trim(), choices["mainAgent.thinkingLevel"], choices["pickleAgent.model"].trim(), choices["pickleAgent.thinkingLevel"],
    TIERS.map((tier) => [tierModel(presets, tier), presets[tier]?.thinking ?? null]), choices["meetingNotes.model"].trim() || tierModel(presets, "fast"),
  ]);
}

export const currentBundle = (core: CoreSettingsValues): Bundle => BUNDLES.find((bundle) => comparable(BUNDLE_CHOICES[bundle]) === comparable(core)) ?? "custom";
export const bundlePatch = (bundle: Bundle): CoreSettingsPatch | undefined => (bundle === "custom" ? undefined : BUNDLE_CHOICES[bundle]);
export const bundleTitle = (bundle: Bundle): string => ({
  automatic: t("settings.taskModels.option.automatic"), claudeSubscription: t("settings.taskModels.bundle.claudeSubscription"),
  openAISubscription: t("settings.taskModels.bundle.openAISubscription"), custom: t("settings.taskModels.bundle.custom"),
})[bundle];
export function bundleDetail(bundle: Bundle): string {
  if (bundle === "automatic") return t("settings.modelBundle.detail.automatic");
  return bundle === "custom" ? t("settings.modelBundle.detail.custom") : t("settings.modelBundle.detail.subscription", bundleTitle(bundle));
}
/** "Custom" is a state, not a choice: listed only while it is the current one. */
export const bundleOptions = (current: Bundle): MenuOption<Bundle>[] => [...BUNDLES, ...(current === "custom" ? (["custom"] as const) : [])].map((bundle) => ({ value: bundle, title: bundleTitle(bundle) }));

// MARK: Menus

/** A saved model that is not in the list stays a choice, so opening the page never changes it. */
export function modelOptions(options: readonly ModelOption[], saved: string, automaticTitle: string): MenuOption<string>[] {
  const isMissing = saved.trim() !== "" && !options.some(({ pattern }) => pattern === saved);
  return [{ value: "", title: automaticTitle }, ...(isMissing ? [{ value: saved, title: t("settings.field.modelOption.saved", saved) }] : []), ...options.map(({ pattern, name }) => ({ value: pattern, title: name }))];
}

/** Only a listed model that says so turns the switch off; the daemon itself never applies fast mode where it does not exist. */
export const lacksFastMode = (options: readonly ModelOption[], model: string): boolean => model.trim() !== "" && options.find(({ pattern }) => pattern === model.trim())?.supportsFastMode === false;

/** A Task level with one of its two choices changed. A level left on automatic is absent. */
export function withTier(presets: TaskPresets, tier: Tier, change: { model?: string; thinking?: ThinkingLevel | undefined }): TaskPresets {
  const { [tier]: before, ...others } = presets;
  const model = change.model === undefined ? before?.model : modelOf(change.model);
  const thinking = "thinking" in change ? change.thinking : before?.thinking;
  return !model && thinking === undefined ? others : { ...others, [tier]: { ...(model ? { model } : {}), ...(thinking === undefined ? {} : { thinking }) } };
}

export type BackgroundModel = "memory.cleanupModel" | "meetingNotes.model" | "virtualMeeting.model" | "pickleAgent.autoNameModel" | "pickleAgent.autoRouteModel";
/** What an unset background model follows. Never Pi's own default model. */
export const followedTier = (model: BackgroundModel): Tier => (model === "memory.cleanupModel" ? "balanced" : "fast");

const FOLLOW_KEYS: Record<BackgroundModel, readonly [plain: string, named: string]> = {
  "memory.cleanupModel": ["settings.models.memoryCleanup.taskBalanced", "settings.models.memoryCleanup.taskBalancedValue"],
  "meetingNotes.model": ["settings.models.meetingNotes.taskFast", "settings.models.meetingNotes.taskFastValue"],
  "virtualMeeting.model": ["settings.models.virtualMeeting.taskFast", "settings.models.virtualMeeting.taskFastValue"],
  "pickleAgent.autoNameModel": ["settings.models.pickleNames.taskFast", "settings.models.pickleNames.taskFastValue"],
  "pickleAgent.autoRouteModel": ["settings.models.autoDelivery.taskFast", "settings.models.autoDelivery.taskFastValue"],
};

/** The unset option of a background model: the level it follows and, when known, that level's model. */
export function followTitle(model: BackgroundModel, presets: TaskPresets, automatic: AutomaticTaskModels | undefined): string {
  const tier = followedTier(model);
  const resolved = tierModel(presets, tier) || automatic?.[tier]?.model;
  const [plain, named] = FOLLOW_KEYS[model];
  return resolved ? t(named, resolved) : t(plain);
}

export function automaticTitles(automatic: AutomaticTaskModels | undefined, tier: Tier): { model: string; thinking: string } {
  const now = automatic?.[tier];
  return {
    model: now ? t("settings.taskModels.option.automaticValue", now.model) : t("settings.taskModels.option.automatic"),
    thinking: now?.thinking ? t("settings.taskModels.option.automaticValue", thinkingTitle(now.thinking)) : t("settings.taskModels.option.automatic"),
  };
}
