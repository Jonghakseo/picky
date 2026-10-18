import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema, ThinkingLevelSchema } from "../../protocol-base.js";

/**
 * Settings the primary daemon owns from step 1c of docs/multi-platform-plan.md,
 * keyed by their `picky settings` names so the CLI, the main agent, and every
 * client name a value the same way. Values use the same encoding as the Mac
 * app's `settings.json`, which seeded them.
 *
 * Adding a key: add it here, run `pnpm --dir agentd run gen:contracts` (the
 * Swift `PickyCoreSettingKey` list is generated from this object), and map it in
 * the Mac app's settings mirror.
 */
export const CoreSettingsValuesSchema = z.object({
  "mainAgent.model": z.string().max(500),
  "mainAgent.thinkingLevel": ThinkingLevelSchema,
  "mainAgent.fastMode": z.boolean(),
  "pickleAgent.model": z.string().max(500),
  "pickleAgent.thinkingLevel": z.union([z.literal("automatic"), ThinkingLevelSchema]),
  "notifications.newPicklesNotifyMainOnCompletion": z.boolean(),
  "notifications.newPicklesNotifyMacOSOnCompletion": z.boolean(),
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
