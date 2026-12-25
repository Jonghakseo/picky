/** The daemon's settings in values this build knows (`PickyCoreSettingsMapping.apply`): a newer daemon may send others. */
import { CoreSettingsValuesSchema } from "@src/features/core-settings/schema";
import { ThinkingLevelSchema } from "@src/protocol-base";

type Values = Record<string, unknown>;
const PRESETS = "mainAgent.taskModelPresets";
const shape: Readonly<Record<string, { safeParse(value: unknown): { success: boolean } }>> = CoreSettingsValuesSchema.shape;

/** A level with a thinking level of a newer build runs on the automatic one; its model and the other levels stay. */
function knownPresets(presets: unknown): unknown {
  if (typeof presets !== "object" || presets === null) return presets;
  return Object.fromEntries(Object.entries(presets).map(([tier, preset]) => {
    if (typeof preset !== "object" || preset === null || !("thinking" in preset) || ThinkingLevelSchema.safeParse(preset.thinking).success) return [tier, preset];
    const { thinking: _, ...rest } = preset;
    return [tier, rest];
  }));
}

/** A value that cannot be read leaves the last one that could on screen. Nothing is written back, so the daemon keeps its own. */
export function knownCoreValues(values: Values, before: Values): Values {
  return Object.fromEntries(Object.entries(values).flatMap(([key, value]) => {
    const read = key === PRESETS ? knownPresets(value) : value;
    if (!shape[key] || shape[key].safeParse(read).success) return [[key, read]];
    return key in before ? [[key, before[key]]] : [];
  }));
}
