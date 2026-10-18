import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

const PluginResourceKindSchema = z.enum(["extension", "skill"]);

/** One installed extension or skill row in the Hub. See `runtime/plugin-resources.ts`. */
const PluginResourceSchema = z.object({
  id: z.string().min(1),
  kind: PluginResourceKindSchema,
  origin: z.enum(["package", "local"]),
  scope: z.enum(["user", "project"]),
  source: z.string().min(1),
  name: z.string().min(1),
  packageName: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  path: z.string().min(1),
  baseDir: z.string().min(1).optional(),
  enabled: z.boolean(),
  skills: z.array(z.string().min(1)),
  tools: z.array(z.string().min(1)),
  commands: z.array(z.string().min(1)),
  events: z.array(z.string().min(1)),
  loadError: z.string().min(1).optional(),
  shadowedBy: z.object({ name: z.string().min(1), path: z.string().min(1) }).optional(),
  removal: z.enum(["package", "trash", "none"]),
  trashPath: z.string().min(1).optional(),
});

/**
 * Pi package management: install/remove/update user-scope packages and report
 * the conflicts and progress the Hub shows. The operations themselves run in
 * `runtime/package-operations.ts` because they drive the Pi SDK package manager.
 * The installed list covers every extension and skill Pi loads, not only packages.
 */
export const packageCommandSchemas = [
  CommandBaseSchema.extend({ type: z.literal("installPackage"), source: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("setupPackage"), source: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("removePackage"), source: z.string().min(1) }),
  CommandBaseSchema.extend({ type: z.literal("checkPackageUpdates") }),
  CommandBaseSchema.extend({ type: z.literal("inspectPackageConflicts"), sources: z.array(z.string().min(1)).max(100) }),
  CommandBaseSchema.extend({ type: z.literal("updatePackage"), source: z.string().min(1) }),
  /** `cwd` adds the resources that one project folder loads on top of the user's. */
  CommandBaseSchema.extend({ type: z.literal("listPluginResources"), cwd: z.string().min(1).optional() }),
  CommandBaseSchema.extend({
    type: z.literal("setPluginResourceEnabled"),
    resourceKind: PluginResourceKindSchema,
    resourceId: z.string().min(1),
    enabled: z.boolean(),
  }),
] as const;

export const packageEventSchemas = [
  EventBaseSchema.extend({
    type: z.literal("packageUpdatesAvailable"),
    commandId: z.string().min(1),
    sources: z.array(z.string().min(1)),
    /** Registry version each source would update to, when agentd could resolve it. */
    latestVersions: z.record(z.string().min(1), z.string().min(1)).optional(),
    failed: z.boolean().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("packageConflicts"),
    commandId: z.string().min(1),
    conflicts: z.array(z.object({
      source: z.string().min(1),
      kind: z.enum(["tool", "skill"]),
      name: z.string().min(1),
      ownerPath: z.string().min(1),
      removal: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("package"), source: z.string().min(1) }),
        z.object({ kind: z.literal("trash"), path: z.string().min(1) }),
        z.object({ kind: z.literal("manual") }),
      ]).optional(),
    })),
    failed: z.boolean().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("packageOperationProgress"),
    requestId: z.string().min(1),
    operation: z.enum(["install", "remove", "update"]),
    source: z.string().min(1),
    message: z.string().min(1),
  }),
  EventBaseSchema.extend({
    type: z.literal("packageOperationCompleted"),
    requestId: z.string().min(1),
    operation: z.enum(["install", "remove", "update", "setup"]),
    source: z.string().min(1),
    ok: z.boolean(),
    errorCode: z.enum(["duplicate", "held", "timeout"]).optional(),
    errorMessage: z.string().min(1).optional(),
    packageChanged: z.boolean().optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("pluginResourceList"),
    commandId: z.string().min(1),
    ok: z.boolean(),
    agentDir: z.string().min(1).optional(),
    /** A live session supplied load errors and registrations. */
    live: z.boolean(),
    resources: z.array(PluginResourceSchema),
    folder: z.object({ path: z.string().min(1), resources: z.array(PluginResourceSchema) }).optional(),
    errorMessage: z.string().min(1).optional(),
  }),
  EventBaseSchema.extend({
    type: z.literal("pluginResourceOperationCompleted"),
    requestId: z.string().min(1),
    resourceId: z.string().min(1),
    ok: z.boolean(),
    errorCode: z.enum(["notFound", "unchanged"]).optional(),
    errorMessage: z.string().min(1).optional(),
  }),
] as const;
