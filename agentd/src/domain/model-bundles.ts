/**
 * One choice that sets every model Picky uses: the main agent, new Pickles, and the three Task
 * levels, plus the model meeting notes run with (the bundle's fast model). The Mac app's settings screen offers the same bundles (`PickyModelBundle`), and
 * `contracts/core-settings/model-bundles.json`, generated from this file, keeps the two equal.
 *
 * Values use the core-settings encoding (`features/core-settings/schema.ts`). The main agent's
 * reasoning stays `off`, which Pi raises to the lowest level a model supports.
 */
export type ModelBundleId = "claudeSubscription" | "openAISubscription";

type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

interface TaskModelPreset {
  model: { provider: string; id: string };
  thinking: ThinkingLevel;
}

export interface ModelBundleSettings {
  "mainAgent.model": string;
  "mainAgent.thinkingLevel": ThinkingLevel;
  "pickleAgent.model": string;
  "pickleAgent.thinkingLevel": ThinkingLevel;
  /** The bundle's fast model, written explicitly; an empty value follows the Task fast level, which reads the same. */
  "meetingNotes.model": string;
  "mainAgent.taskModelPresets": { fast: TaskModelPreset; balanced: TaskModelPreset; powerful: TaskModelPreset };
}

function bundle(provider: string, models: { main: string; pickle: string; fast: string; balanced: string; powerful: string }): ModelBundleSettings {
  return {
    "mainAgent.model": `${provider}/${models.main}`,
    "mainAgent.thinkingLevel": "off",
    "pickleAgent.model": `${provider}/${models.pickle}`,
    "pickleAgent.thinkingLevel": "medium",
    "meetingNotes.model": `${provider}/${models.fast}`,
    "mainAgent.taskModelPresets": {
      fast: { model: { provider, id: models.fast }, thinking: "high" },
      balanced: { model: { provider, id: models.balanced }, thinking: "medium" },
      powerful: { model: { provider, id: models.powerful }, thinking: "high" },
    },
  };
}

export const MODEL_BUNDLES: Readonly<Record<ModelBundleId, ModelBundleSettings>> = {
  claudeSubscription: bundle("anthropic", {
    main: "claude-opus-5-6", pickle: "claude-opus-5-6",
    fast: "claude-haiku-5-5", balanced: "claude-opus-5-6", powerful: "claude-opus-5-6",
  }),
  openAISubscription: bundle("openai-codex", {
    main: "gpt-6.3-astra", pickle: "gpt-6.3-astra",
    fast: "gpt-6-luna", balanced: "gpt-6.3-astra", powerful: "gpt-6.3-astra",
  }),
};

/** Every `provider/model` a bundle uses, so a caller can check the account can use them. */
export function modelBundlePatterns(bundle: ModelBundleSettings): string[] {
  const tasks = Object.values(bundle["mainAgent.taskModelPresets"]).map((preset) => `${preset.model.provider}/${preset.model.id}`);
  return [...new Set([bundle["mainAgent.model"], bundle["pickleAgent.model"], bundle["meetingNotes.model"], ...tasks])];
}

/** The bundle for an account Picky signs in to; providers without one keep automatic. */
export function modelBundleForProvider(providerId: string): ModelBundleId | undefined {
  if (providerId === "anthropic") return "claudeSubscription";
  if (providerId === "openai-codex") return "openAISubscription";
  return undefined;
}

export interface FirstAccountModelBundleInput {
  providerId: string;
  /** Whether any model could already be used before this sign-in. */
  hadUsableModels: boolean;
  settings: {
    "mainAgent.model": string;
    "pickleAgent.model": string;
    "meetingNotes.model"?: string;
    "mainAgent.taskModelPresets": Record<string, unknown>;
  };
}

/**
 * The settings to write when someone connects their first account. Only a user with no
 * usable model before this sign-in, and with every model still on automatic, gets the
 * bundle: anyone who could already work, or who chose a model, keeps what they have.
 */
export function firstAccountModelBundle(input: FirstAccountModelBundleInput): ModelBundleSettings | undefined {
  if (input.hadUsableModels) return undefined;
  const bundleId = modelBundleForProvider(input.providerId);
  if (!bundleId) return undefined;
  const { settings } = input;
  const allAutomatic = settings["mainAgent.model"].trim() === ""
    && settings["pickleAgent.model"].trim() === ""
    && (settings["meetingNotes.model"] ?? "").trim() === ""
    && Object.keys(settings["mainAgent.taskModelPresets"]).length === 0;
  return allAutomatic ? MODEL_BUNDLES[bundleId] : undefined;
}
