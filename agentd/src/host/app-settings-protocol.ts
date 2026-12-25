import { z } from "zod";
import { AppSettingsSchema } from "../features/app-settings/catalog.generated.js";
import { SPEECH_SECRET_ACCOUNTS } from "../features/app-settings/secret-accounts.js";
import { PickySecretAccount } from "../features/app-settings/swift-enums.generated.js";
import { CommandBaseSchema, EventBaseSchema } from "../protocol-base.js";

/**
 * The settings messages of the Host's session endpoint, for a client that has no Mac app to keep `Settings/settings.json`
 * (docs/multi-platform-plan.md section 10). Like the dock layout messages (`dock-layout-protocol.ts`) they belong to the Host and to no
 * daemon, `CommandEnvelopeSchema` does not list them, and a client opts in by naming `appSettings` in `registerAppCapabilities` (the
 * Host removes that name before it passes the registration on). A Host beside the Mac app does not serve them.
 *
 * The primary daemon's core settings (`coreSettingsSnapshot`) are not repeated here.
 *
 * The API keys of the speech services (`SPEECH_SECRET_ACCOUNTS`) are read and written here too, by a desktop client only: a client that
 * registered as `core` (a phone's gateway) is refused.
 *
 * Fixtures: `contracts/app-settings-protocol/*.json`, one per message.
 */

export const APP_SETTINGS_CAPABILITY = "appSettings";

/** A setting, then a field, a display, or a display's group inside it: `["cursor", "showPiCursor"]`. */
const PathSchema = z.array(z.string().min(1).max(500)).min(1).max(3);

export const AppSettingsCommandSchema = z.discriminatedUnion("type", [
  /** Answered with a snapshot, after the secret store has been asked again. */
  CommandBaseSchema.extend({ type: z.literal("getAppSettings") }),
  /**
   * Narrow edits, saved together or not at all. They apply in arrival order to the newest settings, so the last write wins and edits of
   * different fields both survive. `null` clears a setting that may be absent (`uiTheme`, `reviewSidebarWidth`); `remove` takes out an
   * entry or an optional field inside a setting.
   */
  CommandBaseSchema.extend({
    type: z.literal("changeAppSettings"),
    changes: z.array(z.union([
      z.object({ path: PathSchema, remove: z.literal(true) }).strict(),
      z.object({ path: PathSchema, value: z.json() }).strict(),
    ])).min(1).max(100),
  }),
  /** Answered with `appSecretValue`, then its ack. */
  CommandBaseSchema.extend({ type: z.literal("readAppSecret"), account: z.enum(SPEECH_SECRET_ACCOUNTS) }),
  /** Stores the key without the blanks around it; a blank value deletes it. Answered as an edit is: a snapshot, then its ack. */
  CommandBaseSchema.extend({ type: z.literal("writeAppSecret"), account: z.enum(SPEECH_SECRET_ACCOUNTS), value: z.string().max(2_000) }),
]);
export type AppSettingsCommand = z.infer<typeof AppSettingsCommandSchema>;

/**
 * Sent to a client that registered `appSettings`, before any session frame of its bootstrap, and again after every change. The snapshot
 * that answers a command carries that command's id, also when nothing changed, followed by the command's `ack`.
 */
export const AppSettingsSnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("appSettingsSnapshot"),
  commandId: z.string().optional(),
  /** Never falls while the connection lasts; a restarted Host starts over. */
  revision: z.number().int().nonnegative(),
  /** `fresh`: nobody saved a setting here yet. `unreadable`: the file is damaged; these are the defaults and every change is refused. */
  file: z.enum(["fresh", "saved", "unreadable"]),
  settings: AppSettingsSchema,
  /** Whether each API key is in the system's secret store. The keys themselves travel in `appSecretValue` only. */
  secrets: z.record(z.enum(PickySecretAccount), z.enum(["set", "notSet", "unavailable"])),
});
export type AppSettingsSnapshotEvent = z.infer<typeof AppSettingsSnapshotEventSchema>;

/** Sent to the client that asked and to nobody else. Never log it. */
export const AppSecretValueEventSchema = EventBaseSchema.extend({
  type: z.literal("appSecretValue"),
  commandId: z.string(),
  account: z.enum(SPEECH_SECRET_ACCOUNTS),
  /** Absent when no key is stored. */
  value: z.string().min(1).optional(),
});
export type AppSecretValueEvent = z.infer<typeof AppSecretValueEventSchema>;

/** The `code` of the `error` event that answers a command of this protocol, besides `invalidCommand` for one that does not parse. */
export const AppSettingsErrorCodeSchema = z.enum([
  "appSettingsNotRegistered",
  "appSettingsUnknownKey",
  "appSettingsInvalidValue",
  "appSettingsInvalidMainFolder",
  "appSettingsInvalidPiFolder",
  "appSettingsInvalidPiExecutable",
  "appSettingsUnreadable",
  "appSettingsWriteFailed",
  "appSecretDenied",
  "appSecretUnavailable",
]);
export type AppSettingsProtocolErrorCode = z.infer<typeof AppSettingsErrorCodeSchema>;

export const APP_SETTINGS_COMMAND_TYPES: ReadonlySet<string> = new Set(
  AppSettingsCommandSchema.options.map((option) => option.shape.type.value as string),
);
