/** The Plugins page: packages, what ships with Picky, everything Pi loads, and subagents. */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { HostCommand, HostFrame } from "../host/host-client";
import type { CommandName } from "../page/protocol";
import type { PackageConflict, PackageOperation, PluginResourceListing, SubagentsState } from "../page/protocol-plugins";
import { CommandRefusal, Folder, Id, MAX_TEXT_CHARS, Nothing, sendToHost, type CommandContext, type Rows } from "./context";
import { daemonAnswer, operate } from "./daemon-answer";

/** The daemon runs one package command after another and gives each 110 s (`PickyCuratedPluginInstaller`). */
const PACKAGE_TIMEOUT_MS = 180_000;
/** "Update All" may stand before it. */
const UPDATE_TIMEOUT_MS = 1_020_000;
/** A lookup behind the page: it is quiet when it fails and made again at a later visit. */
const LOOKUP_TIMEOUT_MS = 30_000;
/** Copying a folder with its files. */
const BUNDLED_TIMEOUT_MS = 60_000;
/** Windows took up to 10 s for one item. */
const TRASH_TIMEOUT_MS = 90_000;
const PACKAGE_COMMANDS: Record<PackageOperation, string> = { install: "installPackage", remove: "removePackage", update: "updatePackage", setup: "setupPackage" };

const Ids = z.array(Id).max(500);
const Source = z.string().min(1).max(2_000);
const ListedPath = z.object({ path: Folder });
const RoleName = z.string().min(1).max(80);

export const PLUGIN_ROWS: Rows<Extract<CommandName, `plugins.${string}` | `subagents.${string}`>> = {
  "plugins.refresh": {
    args: Nothing,
    run: async (_args, { extensions }) => {
      await extensions.plugins.refresh();
      return null;
    },
  },
  "plugins.checkUpdates": {
    args: Nothing,
    run: async (_args, context, signal) => {
      const { sources, latestVersions = {} } = await operate(context, { type: "checkPackageUpdates" }, { reply: "packageUpdatesAvailable", timeoutMs: LOOKUP_TIMEOUT_MS, signal });
      context.extensions.plugins.setUpdates({ sources: sources as string[], latestVersions: latestVersions as Record<string, string> });
      return null;
    },
  },
  "plugins.inspectConflicts": { args: Nothing, run: async (_args, context, signal) => await inspectConflicts(context, signal) },
  "plugins.setActivity": {
    args: z.object({ busy: Ids, failed: Ids, succeeded: Ids }),
    run: async (activity, { extensions }) => {
      extensions.plugins.setActivity(activity);
      return null;
    },
  },
  "plugins.runPackage": {
    args: z.object({ operation: z.enum(["install", "remove", "update", "setup"]), source: Source }),
    run: async ({ operation, source }, context) => {
      const frame = await daemonAnswer(context, { type: PACKAGE_COMMANDS[operation], source }, { reply: "packageOperationCompleted", timeoutMs: operation === "update" ? UPDATE_TIMEOUT_MS : PACKAGE_TIMEOUT_MS });
      const isDone = frame.ok === true;
      const isChanged = operation !== "setup" && (isDone || frame.packageChanged === true);
      if (isChanged) {
        context.extensions.plugins.packageChanged(source);
        await filesChanged(context);
      }
      if (isDone) return { ok: true };
      return { ok: false, message: typeof frame.errorMessage === "string" ? frame.errorMessage : "The package command failed.", isChanged, ...(typeof frame.errorCode === "string" ? { errorCode: frame.errorCode } : {}) };
    },
  },
  "plugins.installBundled": {
    args: z.object({ name: Id, updateOnly: z.boolean().optional(), reviewed: z.string().min(1).optional() }),
    run: (args, context) => changeBundled(context, { type: "installBundledPlugin", ...args }),
  },
  "plugins.removeBundled": { args: z.object({ name: Id }), run: (args, context) => changeBundled(context, { type: "removeBundledPlugin", ...args }) },
  "plugins.ensureSubagentSkills": {
    args: Nothing,
    run: async (_args, context) => {
      const { names } = await context.extensions.plugins.ask({ type: "ensureSubagentSkills" }, "changedFiles", BUNDLED_TIMEOUT_MS);
      if (names.length > 0) await filesChanged(context);
      return { isChanged: names.length > 0 };
    },
  },
  "plugins.compareSkill": {
    args: z.object({ name: Id }),
    run: async (args, { extensions }) => {
      const { comparison } = await extensions.plugins.ask({ type: "compareBundledSkill", ...args }, "comparison");
      return comparison ? { comparison } : {};
    },
  },
  "plugins.keepRecommendation": { args: z.object({ recommendationId: Id }), run: (args, context) => sendToHost(context, { type: "keepPluginRecommendation", ...args }) },
  "plugins.projectFolders": {
    args: Nothing,
    run: async (_args, { extensions, settings }) => {
      const { folders } = await extensions.plugins.ask({ type: "listPluginProjectFolders", ...defaultFolder(settings.state().values) }, "projectFolders");
      return { folders };
    },
  },
  "plugins.listResources": {
    args: z.object({ folder: Folder.optional() }),
    run: async ({ folder }, context, signal) => {
      const { agentDir, resources, folder: added } = await operate(context, { type: "listPluginResources", ...(folder ? { cwd: folder } : {}) }, { reply: "pluginResourceList", signal }) as HostFrame & PluginResourceListing;
      const listing = { ...(agentDir === undefined ? {} : { agentDir }), resources, ...(added ? { folder: added } : {}) };
      context.extensions.plugins.noteListing(listing);
      return listing;
    },
  },
  "plugins.setResourceEnabled": {
    args: z.object({ kind: z.enum(["extension", "skill"]), id: Id, enabled: z.boolean() }),
    run: async ({ kind, id, enabled }, context) => {
      await operate(context, { type: "setPluginResourceEnabled", resourceKind: kind, resourceId: id, enabled }, { reply: "pluginResourceOperationCompleted" });
      context.extensions.reload.noteChanged();
      return null;
    },
  },
  "plugins.trash": {
    args: ListedPath,
    run: async ({ path }, context) => {
      await sendToHost(context, { type: "trashPluginResource", path: listed(context, path) }, TRASH_TIMEOUT_MS);
      await filesChanged(context);
      return null;
    },
  },
  "plugins.isFolder": {
    args: ListedPath,
    run: async ({ path }, context) => ({ isFolder: await stat(listed(context, path)).then((found) => found.isDirectory(), () => false) }),
  },
  "plugins.openFolder": { args: ListedPath, run: async ({ path }, context) => await open(context, "openFile", listed(context, path)) },
  "plugins.reveal": { args: ListedPath, run: async ({ path }, context) => await open(context, "revealFile", listed(context, path)) },
  "plugins.openSkill": {
    args: z.object({ name: z.string().regex(/^[\w-]{1,100}$/) }),
    run: async ({ name }, context) => {
      const { agentFolder } = context.extensions.plugins;
      if (agentFolder === undefined) throw notListed();
      return await open(context, "openFile", join(agentFolder, "skills", name, "SKILL.md"));
    },
  },
  "plugins.reload": {
    args: Nothing,
    run: async (_args, { extensions }) => {
      extensions.reload.noteChanged();
      return null;
    },
  },

  "subagents.read": { args: Nothing, run: async (_args, context, signal) => await subagents(context, { type: "getSubagents" }, signal) },
  "subagents.setEnabled": {
    args: z.object({ enabled: z.boolean() }),
    run: async (args, context) => {
      const state = await subagents(context, { type: "setSubagentsEnabled", ...args });
      context.extensions.reload.noteChanged();
      return state;
    },
  },
  "subagents.saveRole": {
    args: z.object({ name: RoleName, originalName: RoleName.optional(), description: z.string().max(MAX_TEXT_CHARS).optional(), tier: z.enum(["fast", "balanced", "powerful"]), prompt: z.string().max(MAX_TEXT_CHARS) }),
    run: (role, context) => subagents(context, { type: "saveSubagentRole", ...role }),
  },
  "subagents.deleteRole": { args: z.object({ name: RoleName }), run: (args, context) => subagents(context, { type: "deleteSubagentRole", ...args }) },
  "subagents.restoreRole": { args: z.object({ name: RoleName }), run: (args, context) => subagents(context, { type: "restoreSubagentRole", ...args }) },
};

async function subagents(context: CommandContext, command: HostCommand, signal?: AbortSignal): Promise<SubagentsState> {
  return (await operate(context, command, { reply: "subagentsResult", ...(signal ? { signal } : {}) })).state as SubagentsState;
}

async function inspectConflicts(context: CommandContext, signal: AbortSignal): Promise<null> {
  const { plugins } = context.extensions;
  if (plugins.state().catalog === null) await plugins.refresh();
  const found = plugins.beginInspection();
  const { conflicts } = await operate(context, { type: "inspectPackageConflicts", sources: plugins.checkedSources() }, { reply: "packageConflicts", timeoutMs: LOOKUP_TIMEOUT_MS, signal });
  found(conflicts as PackageConflict[]);
  return null;
}

async function changeBundled(context: CommandContext, command: HostCommand): Promise<null> {
  await context.extensions.plugins.ask(command, "bundled", BUNDLED_TIMEOUT_MS);
  await filesChanged(context);
  return null;
}

/** The conversations load it, and the page sees the new state before the command's result. */
async function filesChanged({ extensions, log }: CommandContext): Promise<void> {
  extensions.reload.noteChanged();
  await extensions.plugins.refresh().catch((error: unknown) => log("reading the plugins failed", { error: error instanceof Error ? error.message : String(error) }));
}

function listed({ extensions }: CommandContext, path: string): string {
  if (!extensions.plugins.isListed(path)) throw notListed();
  return path;
}

function notListed(): CommandRefusal {
  return new CommandRefusal("notListed", "Picky did not list this file.");
}

async function open({ shell }: CommandContext, how: "openFile" | "revealFile", path: string): Promise<null> {
  if (!shell) throw new CommandRefusal("noShell", "This needs the Picky app.");
  await shell[how](path);
  return null;
}

/** Where new Pickles start: its own files count first. */
function defaultFolder(values: Record<string, unknown>): { defaultFolder?: string } {
  const folder = values["pickleAgent.defaultCwd"];
  return typeof folder === "string" && folder !== "" ? { defaultFolder: folder } : {};
}
