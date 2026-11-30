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
 * app's `settings.json`, whose copy the app hands over once.
 *
 * Adding a key: add it here and its default in `defaults.ts`, run
 * `pnpm --dir agentd run gen:contracts` (the Swift `PickyCoreSettingKey` list and
 * `contracts/core-settings/defaults.json` are generated from them), and map it
 * in the Mac app's settings mirror. A key reaches `picky settings` only through
 * an entry in `cli-exposure.ts`.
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
  /** The model memory cleanup runs with (`provider/id`). Empty follows the Task fast tier's model and thinking level. */
  "memory.cleanupModel": z.string().max(500),
  /** The model meeting notes run with (`provider/id`). Empty follows the Task fast tier's model. Its thinking level is the fast tier's either way. */
  "meetingNotes.model": z.string().max(500),
  /** Whether Picky names a new Pickle from its first message. A name the user gives always wins. */
  "pickleAgent.autoName": z.boolean(),
  /** The model that names Pickles (`provider/id`). Empty follows the Task fast tier's model. */
  "pickleAgent.autoNameModel": z.string().max(500),
  /** Whether Picky decides how a message sent to a working Pickle is delivered (steer, after the work, or stop and deliver). Off: every plain send is a steer. */
  "pickleAgent.autoRoute": z.boolean(),
  "pickleAgent.autoRouteModel": z.string().max(500),
  /** The model a virtual meeting talks with (`provider/id`). Empty follows the Task fast tier's model. Its thinking level is the fast tier's either way. */
  "virtualMeeting.model": z.string().max(500),
}).strict();
export type CoreSettingsValues = z.infer<typeof CoreSettingsValuesSchema>;
export type CoreSettingKey = keyof CoreSettingsValues;
export const CORE_SETTING_KEYS = Object.keys(CoreSettingsValuesSchema.shape) as CoreSettingKey[];
const CoreSettingKeySchema = z.enum(CORE_SETTING_KEYS as [CoreSettingKey, ...CoreSettingKey[]]);

export const CoreSettingsPatchSchema = CoreSettingsValuesSchema.partial().strict();
export type CoreSettingsPatch = z.infer<typeof CoreSettingsPatchSchema>;

export const coreSettingsCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("getCoreSettings") }),
  /**
   * The Mac app hands over its older copy (its settings.json) once. Each key no
   * client has set takes the value from it, or its default when that value is
   * missing or invalid; keys already set keep theirs. Values are checked key by
   * key, so one bad value does not reject the rest.
   */
  CommandBaseSchema.extend({ type: z.literal("seedCoreSettings"), value: z.record(z.string(), z.unknown()) }),
  /** Sets some values. Changes apply in arrival order, so the last write wins. */
  CommandBaseSchema.extend({ type: z.literal("updateCoreSettings"), value: CoreSettingsPatchSchema }),
] as const;

export const coreSettingsEventSchemas = [
  /**
   * The daemon's core settings, sent to the client that asked and to every
   * client after a change. `settings` always holds every key; `unsetKeys` lists
   * the keys no client has set, which hold the daemon's default until the Mac
   * app hands over its copy. `commandId` names the seed or update command whose
   * result this is, also when it changed nothing, so a client can tell when the
   * daemon has taken its edit.
   */
  EventBaseSchema.extend({
    type: z.literal("coreSettingsSnapshot"),
    settings: CoreSettingsValuesSchema,
    unsetKeys: z.array(CoreSettingKeySchema),
    revision: z.number().int().nonnegative(),
    commandId: z.string().optional(),
  }),
] as const;
