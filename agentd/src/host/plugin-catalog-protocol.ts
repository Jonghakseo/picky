import { z } from "zod";
import { ConnectorStatusSchema } from "../features/connectors/schema.js";
import { packageEventSchemas } from "../features/package/schema.js";
import { CommandBaseSchema, EventBaseSchema } from "../protocol-base.js";

/**
 * The plugin catalog messages of the Host's session endpoint (docs/multi-platform-plan.md section 10.3): what Picky offers, what is
 * installed, the plugins that ship with Picky, and what the Plugins and Integrations pages keep. Like the Pickle folder messages they
 * belong to the Host and to no daemon, and a client opts in by naming `pluginCatalog` in `registerAppCapabilities`.
 *
 * Packages stay with the daemon, which runs Pi: `installPackage`, `checkPackageUpdates`, `inspectPackageConflicts`, `listPluginResources`
 * and the rest are not repeated here. After a change of files (`changedFiles` below) a client sends `reloadPlugins`, as after a package.
 *
 * Fixtures: `contracts/plugin-catalog-protocol/*.json`.
 */

export const PLUGIN_CATALOG_CAPABILITY = "pluginCatalog";

const IdSchema = z.string().min(1);
const IdsSchema = z.array(IdSchema).max(500);

// MARK: The catalog

export const PluginCategorySchema = z.enum(["development", "research", "taskManagement", "content"]);

/** Texts are keys of the app's string catalog; `icon` is the name of an SF Symbol. */
export const CatalogPluginSchema = z.object({
  id: IdSchema,
  /** Set for what ships with Picky: files the Host copies into the Pi folder, or a `feature`, which is only the core setting `setting`. */
  bundled: z.enum(["extension", "skill", "feature"]).optional(),
  /** As Pi's settings name a package; `bundled:<kind>:<id>` for what ships with Picky. */
  source: IdSchema,
  /** What it adds to Pi. Only searched. */
  command: z.string(),
  category: PluginCategorySchema,
  provider: z.string(),
  icon: z.string(),
  kind: z.enum(["extension", "skill"]),
  /** Picky depends on it (Cron): never offered, turned off or removed. */
  isRequired: z.boolean().optional(),
  /** `inspectPackageConflicts` knows its tools and skills. */
  checksDuplicates: z.boolean().optional(),
  /** Packages it takes over from; an install removes them first. */
  replaces: z.array(z.string()).optional(),
  /** Published once per language under the same tool names: one edition of a family is offered. */
  edition: z.object({ family: z.string(), language: z.string() }).optional(),
  setting: z.string().optional(),
  /** Its description has a place for the main agent's name. */
  namesAgent: z.boolean().optional(),
  title: z.string(),
  description: z.string(),
  useCases: z.array(z.string()),
  /** One-time setup of a tool it needs. */
  setup: z.string().optional(),
});
export type CatalogPlugin = z.infer<typeof CatalogPluginSchema>;

export const PluginCatalogSchema = z.object({
  plugins: z.array(CatalogPluginSchema),
  categories: z.array(z.object({ id: PluginCategorySchema, title: z.string() })),
  recommendations: z.array(z.object({ id: IdSchema, plugin: IdSchema, replacement: IdSchema.optional(), reason: z.string() })),
  dashboard: z.object({ pool: z.array(IdSchema), limit: z.number().int() }),
  subagentSkills: z.array(IdSchema),
});
export type PluginCatalog = z.infer<typeof PluginCatalogSchema>;

// MARK: What is installed, and what may be done with it

export const BundledPluginStateSchema = z.object({
  name: IdSchema,
  kind: z.enum(["extension", "skill", "feature"]),
  state: z.enum(["bundleMissing", "notInstalled", "installed", "outdated", "legacySymlink", "developerOverride", "conflict"]),
  /** With `developerOverride`: where the link points. */
  target: z.string().optional(),
  /** With `conflict`. */
  reason: z.string().optional(),
  /** An outdated skill that is not as Picky installed it. The fingerprint names the text a user reviews; null when the folder cannot be read. */
  modifiedSkill: z.object({ fingerprint: z.string().nullable() }).optional(),
});
export type BundledPluginState = z.infer<typeof BundledPluginStateSchema>;

const PackageConflictSchema = packageEventSchemas[1].shape.conflicts.element;
export type PackageConflict = z.infer<typeof PackageConflictSchema>;

/** Only the client knows these: changes on their way, and the result a card shows. By plugin id. */
export const PluginActivitySchema = z.object({ busy: IdsSchema, failed: IdsSchema, succeeded: IdsSchema });
export type PluginActivity = z.infer<typeof PluginActivitySchema>;

export const PluginStateSchema = z.object({
  id: IdSchema,
  isInstalled: z.boolean(),
  /** The package as Pi's settings have it, which is what `removePackage` must name. */
  installedSource: z.string().optional(),
  isPinned: z.boolean(),
  version: z.string().optional(),
  bundled: BundledPluginStateSchema.optional(),
  isUnofferedEdition: z.boolean(),
  isVisible: z.boolean(),
  canInstall: z.boolean(),
  canRemove: z.boolean(),
  hasUpdate: z.boolean(),
  /** False for a skill the user edited: that one is compared first. */
  allowsBulkUpdate: z.boolean(),
  canRemoveDuplicates: z.boolean(),
  /** Packages to remove before the install, in this order. */
  replacedSources: z.array(z.string()),
  /** Other copies that stop the install, or that the user has to remove: their paths. */
  blockingOwners: z.array(z.string()),
});
export type PluginState = z.infer<typeof PluginStateSchema>;

export const PluginAdviceSchema = z.object({
  /** Of `recommendations`. */
  id: IdSchema,
  /** The user kept the plugin: only its details still show the advice. */
  isKept: z.boolean(),
  canInstallReplacement: z.boolean(),
  canRemoveCurrent: z.boolean(),
});
export type PluginAdvice = z.infer<typeof PluginAdviceSchema>;

export const PluginStatesSchema = z.object({ plugins: z.array(PluginStateSchema), dashboard: z.array(IdSchema), advice: z.array(PluginAdviceSchema) });
export type PluginStates = z.infer<typeof PluginStatesSchema>;

export const SkillComparisonSchema = z.object({
  /** The installed folder has a `SKILL.md`. */
  canOpen: z.boolean(),
  /** `gap` stands for lines that are left out. A change without `lines` is a file that differs and cannot be shown. */
  changes: z.array(z.object({ path: z.string(), lines: z.array(z.object({ mark: z.enum(["removed", "added", "same", "gap"]), text: z.string() })).optional() })),
});
export type SkillComparison = z.infer<typeof SkillComparisonSchema>;

export const GmailSetupSchema = z.object({
  /** The console pages of the manual steps, in order. */
  pages: z.array(z.object({ step: z.enum(["createProject", "enableGmailAPI", "consentScreen", "createClient"]), url: z.string() })),
  /** The first message of a Pickle that does the setup. */
  instruction: z.string(),
});
export type GmailSetup = z.infer<typeof GmailSetupSchema>;

// MARK: Messages

export const PluginCatalogCommandSchema = z.discriminatedUnion("type", [
  CommandBaseSchema.extend({ type: z.literal("getPluginCatalog") }),
  /** Reads the disk and decides. `updates` and `conflicts` are the daemon's last answers (`packageUpdatesAvailable`, `packageConflicts`). */
  CommandBaseSchema.extend({
    type: z.literal("readPluginStates"),
    /** The app's language: which edition of a plugin is offered. */
    language: z.string().min(1),
    updates: z.array(z.string()).max(1000).optional(),
    conflicts: z.array(PackageConflictSchema).max(1000).optional(),
    activity: PluginActivitySchema.optional(),
  }),
  /** `updateOnly` refuses when Picky's copy is gone meanwhile. `reviewed` is the fingerprint of the edited skill the user agreed to replace. */
  CommandBaseSchema.extend({ type: z.literal("installBundledPlugin"), name: IdSchema, updateOnly: z.boolean().optional(), reviewed: z.string().min(1).optional() }),
  CommandBaseSchema.extend({ type: z.literal("removeBundledPlugin"), name: IdSchema }),
  /** Installs the subagent skills that are missing and updates the ones nobody edited. A failure is only logged. */
  CommandBaseSchema.extend({ type: z.literal("ensureSubagentSkills") }),
  CommandBaseSchema.extend({ type: z.literal("compareBundledSkill"), name: IdSchema }),
  /** The folders whose own files add Pi resources: the default folder, then the pinned and the recent ones the Host keeps. */
  CommandBaseSchema.extend({ type: z.literal("listPluginProjectFolders"), defaultFolder: z.string().optional() }),
  /** Moves a `trashPath` or a conflict's `trash` path the daemon reported to the Trash or the Recycle Bin. */
  CommandBaseSchema.extend({ type: z.literal("trashPluginResource"), path: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("keepPluginRecommendation"), recommendationId: IdSchema }),
  /** Hands over the ids an app kept itself. Accepted once; they join the ones the Host has. */
  CommandBaseSchema.extend({ type: z.literal("seedKeptPluginRecommendations"), recommendationIds: IdsSchema }),
  /** The daemon's last `connectorList`, for the next page that opens before it answers. */
  CommandBaseSchema.extend({ type: z.literal("rememberConnectors"), connectors: z.array(ConnectorStatusSchema).max(50) }),
  CommandBaseSchema.extend({ type: z.literal("getGmailSetup"), language: z.string().min(1) }),
]);
export type PluginCatalogCommand = z.infer<typeof PluginCatalogCommandSchema>;

/** Sent on registration and after every change. The one that answers a command carries its id and is followed by the command's `ack`. */
export const PluginCatalogSnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("pluginCatalogSnapshot"),
  commandId: z.string().optional(),
  revision: z.number().int().nonnegative(),
  /** An app handed its kept recommendations over. */
  seeded: z.boolean(),
  keptRecommendations: z.array(z.string()),
  /** Absent until a list was remembered. */
  connectors: z.array(ConnectorStatusSchema).optional(),
});

export const PluginCatalogResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("catalog"), catalog: PluginCatalogSchema }),
  z.object({ kind: z.literal("states"), states: PluginStatesSchema }),
  z.object({ kind: z.literal("bundled"), bundled: BundledPluginStateSchema }),
  z.object({ kind: z.literal("changedFiles"), names: z.array(z.string()) }),
  /** `fingerprint` is what `installBundledPlugin` takes as `reviewed`. Without a comparison one of the folders cannot be read. */
  z.object({ kind: z.literal("comparison"), fingerprint: z.string().optional(), comparison: SkillComparisonSchema.optional() }),
  z.object({ kind: z.literal("projectFolders"), folders: z.array(z.string()) }),
  z.object({ kind: z.literal("gmailSetup"), setup: GmailSetupSchema }),
]);
export type PluginCatalogResult = z.infer<typeof PluginCatalogResultSchema>;

/** Answers a command that asks for something. */
export const PluginCatalogResultEventSchema = EventBaseSchema.extend({ type: z.literal("pluginCatalogResult"), commandId: z.string(), result: PluginCatalogResultSchema });

/** Files of these plugins changed and this client did not ask for it: another client did, or the Host when it started. */
export const PluginFilesChangedEventSchema = EventBaseSchema.extend({ type: z.literal("pluginFilesChanged"), names: z.array(z.string()) });

export const PluginCatalogErrorCodeSchema = z.enum([
  "pluginCatalogNotRegistered",
  "bundledPluginUnknown",
  /** This build does not carry it. */
  "bundledPluginMissing",
  /** The place is taken by something that is not Picky's. */
  "bundledPluginConflict",
  /** The skill is not the one that was reviewed, or not as Picky installed it. */
  "bundledPluginChanged",
  "bundledPluginNotInstalled",
  "bundledPluginNotManaged",
  "bundledPluginFailed",
  "pluginTrashRefused",
  "pluginTrashMissing",
  "pluginTrashFailed",
  "pluginRecommendationUnknown",
  "pluginCatalogFailed",
]);
export type PluginCatalogErrorCode = z.infer<typeof PluginCatalogErrorCodeSchema>;

export const PLUGIN_CATALOG_COMMAND_TYPES: ReadonlySet<string> = new Set(PluginCatalogCommandSchema.options.map((option) => option.shape.type.value as string));
