/**
 * Task routing configuration.
 *
 * Picky owns this configuration. The original extension also read a `task` key from Pi's global
 * `settings.json` and the nearest project `.pi/task.json`; those user-file sources are deliberately
 * not ported. Defaults derive from the main agent's current model (see `PRESET_CATALOG`); the user
 * can replace a tier's model, its thinking level, or both in Picky's settings
 * (`TaskPresetOverrides`). The tier itself is chosen by the main agent when it creates or revises a
 * Task (`TIER_CRITERIA`); there is no separate evaluation model call.
 */

import type { ModelSelection, TaskConfig, TaskTier, ThinkingLevel } from "../types.js";

export const TASK_TIERS: readonly TaskTier[] = ["fast", "balanced", "powerful"];

/** The tier a Task runs on when the main agent does not choose one. */
export const DEFAULT_TASK_TIER: TaskTier = "balanced";

/** What each tier is for. The main agent's Task tool shows these when it picks a tier. */
export const TIER_CRITERIA: Record<TaskTier, string> = {
  fast: "Mechanical, local, well-specified work: a single small edit, a rename, reading or summarizing a few files, running a known command.",
  balanced:
    "Normal engineering work: a focused feature or bug fix across a handful of files, writing tests, investigating a known symptom.",
  powerful:
    "Hard work: cross-cutting refactors, ambiguous root-cause analysis, architecture or API design, tasks whose scope is unclear or spans many subsystems.",
};

export const isTaskTier = (value: unknown): value is TaskTier =>
  typeof value === "string" && TASK_TIERS.includes(value as TaskTier);

/** Thinking level each tier gets when it reuses the parent model. */
export const DEFAULT_TIER_THINKING: Record<TaskTier, ThinkingLevel> = {
  fast: "low",
  balanced: "medium",
  powerful: "high",
};

export interface ParentModel {
  provider: string;
  id: string;
}

export interface ProviderPresetEntry {
  presets: Record<TaskTier, ModelSelection>;
}

const select = (provider: string, model: string, thinking: ThinkingLevel): ModelSelection => ({
  provider,
  model,
  thinking,
});

/**
 * Per-provider defaults. Keys are Pi provider ids and every model id below exists in the Pi 1.11.0
 * catalog for that exact provider. Providers that merely proxy the same families (openrouter,
 * vercel-ai-gateway, github-copilot, amazon-bedrock, ...) use different model ids, so they are not
 * guessed here: see `resolveDefaultPresets`.
 */
export const PRESET_CATALOG: Readonly<Record<string, ProviderPresetEntry>> = {
  "openai-codex": {
    presets: {
      fast: select("openai-codex", "gpt-6-luna", "low"),
      balanced: select("openai-codex", "gpt-6.3-astra", "medium"),
      powerful: select("openai-codex", "gpt-6.3-astra", "high"),
    },
  },
  openai: {
    presets: {
      fast: select("openai", "gpt-6-luna", "low"),
      balanced: select("openai", "gpt-6.1-sol", "medium"),
      powerful: select("openai", "gpt-6.3-astra", "high"),
    },
  },
  anthropic: {
    presets: {
      fast: select("anthropic", "claude-haiku-5-5", "low"),
      balanced: select("anthropic", "claude-sonnet-5-5", "medium"),
      powerful: select("anthropic", "claude-opus-5-6", "high"),
    },
  },
};

/** How the built-in presets were derived. */
export type PresetSource = "catalog" | "parent-model";

export interface ResolvedDefaultPresets {
  source: PresetSource;
  provider: string;
  presets: Record<TaskTier, ModelSelection>;
}

export function isKnownPresetProvider(provider: string | undefined): boolean {
  return provider !== undefined && Object.hasOwn(PRESET_CATALOG, provider);
}

/**
 * Catalog presets for the parent provider when known. Otherwise every tier reuses the parent model
 * itself and only the thinking level changes: an unknown provider never gets switched to a model id
 * that may not exist there.
 */
export function resolveDefaultPresets(parentModel: ParentModel): ResolvedDefaultPresets {
  const entry = PRESET_CATALOG[parentModel.provider];
  if (entry) {
    return {
      source: "catalog",
      provider: parentModel.provider,
      presets: { ...entry.presets },
    };
  }
  return {
    source: "parent-model",
    provider: parentModel.provider,
    presets: {
      fast: select(parentModel.provider, parentModel.id, DEFAULT_TIER_THINKING.fast),
      balanced: select(parentModel.provider, parentModel.id, DEFAULT_TIER_THINKING.balanced),
      powerful: select(parentModel.provider, parentModel.id, DEFAULT_TIER_THINKING.powerful),
    },
  };
}

/** The user's choice for one tier. An absent field keeps the automatic preset's value. */
export interface TaskPresetOverride {
  model?: { provider: string; id: string };
  thinking?: ThinkingLevel;
}

export type TaskPresetOverrides = Partial<Record<TaskTier, TaskPresetOverride>>;

/**
 * The automatic presets with the user's choices applied. A model chosen without a thinking level
 * keeps the tier's automatic thinking level, so a cheaper model still thinks less on fast work.
 */
export function applyPresetOverrides(
  presets: Readonly<Record<TaskTier, ModelSelection>>,
  overrides: TaskPresetOverrides = {},
): Record<TaskTier, ModelSelection> {
  const applied = {} as Record<TaskTier, ModelSelection>;
  for (const tier of TASK_TIERS) {
    const base = presets[tier];
    const override = overrides[tier];
    applied[tier] = {
      provider: override?.model?.provider ?? base.provider,
      model: override?.model?.id ?? base.model,
      thinking: override?.thinking ?? base.thinking,
    };
  }
  return applied;
}

/** The effective tier models for one revision, derived from the main agent's current model. */
export function buildTaskConfig(parentModel: ParentModel, overrides: TaskPresetOverrides = {}): TaskConfig {
  return { presets: applyPresetOverrides(resolveDefaultPresets(parentModel).presets, overrides) };
}
