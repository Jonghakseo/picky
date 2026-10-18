import { z } from "zod";
import { MainAgentNameError, normalizeMainAgentName } from "../../domain/main-agent-name.js";
import { CommandBaseSchema, EventBaseSchema, ThinkingLevelSchema } from "../../protocol-base.js";
import { MainTaskModelPresetsSchema, type MainTaskModelPresets } from "../main-tasks/schema.js";

function isValidMainAgentName(value: string): boolean {
  try {
    normalizeMainAgentName(value);
    return true;
  } catch (error) {
    if (error instanceof MainAgentNameError) return false;
    throw error;
  }
}

/** Stored in the form `normalizeMainAgentName` returns, the same string the Mac app keeps. */
const MainAgentDisplayNameSchema = z.string()
  .refine(isValidMainAgentName, { message: "Invalid main agent display name" })
  .transform((value) => normalizeMainAgentName(value));

/**
 * Built-in main-agent tools the user turned off. Kept as plain names, sorted and
 * without repeats so the same set always compares equal; a name this build does
 * not know may come from a newer one and is kept.
 */
const DisabledBuiltinToolsSchema = z.array(z.string().min(1).max(200)).max(100)
  .transform((names) => [...new Set(names)].sort());

/**
 * The user's Task model per tier, in the shape the Task engine reads. A tier
 * left on automatic is absent, whether it arrived as `{}` or not at all.
 */
const TaskModelPresetsSchema = MainTaskModelPresetsSchema.transform((presets) => {
  const chosen: MainTaskModelPresets = {};
  for (const tier of ["fast", "balanced", "powerful"] as const) {
    const preset = presets[tier];
    if (preset?.model || preset?.thinking) chosen[tier] = preset;
  }
  return chosen;
});

/**
 * Settings the primary daemon owns from step 1c of docs/multi-platform-plan.md,
 * keyed by their `picky settings` names so the CLI, the main agent, and every
 * client name a value the same way. Values use the same encoding as the Mac
 * app's `settings.json`, which seeded them.
 *
 * Adding a key: add it here, run `pnpm --dir agentd run gen:contracts` (the
 * Swift `PickyCoreSettingKey` list is generated from this object), and map it in
 * the Mac app's settings mirror. A key reaches `picky settings` only through an
 * entry in `cli-exposure.ts`.
 */
export const CoreSettingsValuesSchema = z.object({
  "mainAgent.model": z.string().max(500),
  "mainAgent.thinkingLevel": ThinkingLevelSchema,
  "mainAgent.fastMode": z.boolean(),
  "pickleAgent.model": z.string().max(500),
  "pickleAgent.thinkingLevel": z.union([z.literal("automatic"), ThinkingLevelSchema]),
  "notifications.newPicklesNotifyMainOnCompletion": z.boolean(),
  "notifications.newPicklesNotifyMacOSOnCompletion": z.boolean(),
  "mainAgent.displayName": MainAgentDisplayNameSchema,
  "mainAgent.disabledBuiltinTools": DisabledBuiltinToolsSchema,
  "mainAgent.taskModelPresets": TaskModelPresetsSchema,
  /** Where new Pickles start when nothing else picks a folder. Stored as given; the Mac app checks that it exists. */
  "pickleAgent.defaultCwd": z.string().trim().min(1).max(4096),
}).strict();
export type CoreSettingsValues = z.infer<typeof CoreSettingsValuesSchema>;
export type CoreSettingKey = keyof CoreSettingsValues;
export const CORE_SETTING_KEYS = Object.keys(CoreSettingsValuesSchema.shape) as CoreSettingKey[];

export const CoreSettingsPatchSchema = CoreSettingsValuesSchema.partial().strict();
export type CoreSettingsPatch = z.infer<typeof CoreSettingsPatchSchema>;

export const coreSettingsCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("getCoreSettings") }),
  /** The Mac app hands over its current values once, while the daemon has none. A later seed is ignored. */
  CommandBaseSchema.extend({ type: z.literal("seedCoreSettings"), value: CoreSettingsValuesSchema }),
  /** Changes some values. Rejected until the daemon has been seeded. */
  CommandBaseSchema.extend({ type: z.literal("updateCoreSettings"), value: CoreSettingsPatchSchema }),
] as const;

export const coreSettingsEventSchemas = [
  /**
   * The daemon's core settings, sent to the client that asked and to every
   * client after a change. `settings` is absent until a client seeded them; the
   * daemon then keeps running on the values it started with.
   */
  EventBaseSchema.extend({
    type: z.literal("coreSettingsSnapshot"),
    settings: CoreSettingsValuesSchema.optional(),
    revision: z.number().int().nonnegative(),
  }),
] as const;
