/** The Plugins page's part of the page protocol. The Dashboard reads the `plugins` topic too. */
import type { PackageConflict, PluginActivity, PluginCatalog, PluginStates, SkillComparison } from "@src/host/plugin-catalog-protocol";
import type { EventEnvelope } from "@src/protocol";

type Event<T extends EventEnvelope["type"]> = Extract<EventEnvelope, { type: T }>;
export type { PackageConflict, PluginActivity, PluginCatalog, PluginStates, SkillComparison };
export type PackageOperation = Event<"packageOperationCompleted">["operation"];
export type PluginResourceListing = Pick<Event<"pluginResourceList">, "agentDir" | "resources" | "folder">;
export type SubagentsState = NonNullable<Event<"subagentsResult">["state"]>;

/** Whether the conversations have the last change of plugins, MCP servers, or subagents. client-core applies each by itself. */
export interface PluginReloadState {
  hasPendingChanges: boolean;
  isReloading: boolean;
  /** `sessions`: some conversations failed to reload. `refused` carries the Host's words. */
  error: { code: "timeout" | "disconnected" | "sessions" | "refused"; message?: string } | null;
  /** Grows with every reload that ended: what a listing says about loading may be different now. */
  finished: number;
}

export interface PluginsState {
  /** The user's folder, which paths show as `~`. */
  home: string;
  /** Texts are catalog keys. Null until the Host sent it. */
  catalog: PluginCatalog | null;
  /** What is installed and what may be done with it, for the activity `plugins.setActivity` named last. */
  states: PluginStates | null;
  /** Null until packages were looked up once. */
  updates: { sources: string[]; latestVersions: Record<string, string> } | null;
  /** Other installed copies of the catalog's tools and skills. */
  conflicts: PackageConflict[];
  reload: PluginReloadState;
}

type Done = null;
export type RoleSave = { name: string; originalName?: string; description?: string; tier: SubagentsState["roles"][number]["tier"]; prompt: string };

export interface PluginCommands {
  /** Reads the disk again. A first subscriber of the topic causes it by itself. */
  "plugins.refresh": { args: Record<string, never>; result: Done };
  /** Asks the package registry, on the network. The answer is in the topic. */
  "plugins.checkUpdates": { args: Record<string, never>; result: Done };
  /** Looks for other copies of what the catalog offers. The answer is in the topic. */
  "plugins.inspectConflicts": { args: Record<string, never>; result: Done };
  /** What the cards show now, by plugin id: a changing or failed plugin stays in the list, and advice waits for it. */
  "plugins.setActivity": { args: PluginActivity; result: Done };
  /**
   * `source` as `installedSource` has it. A failure that npm or the daemon ended with is a result: `isChanged` says that files had
   * changed before it, and `errorCode` is `duplicate`, `held`, `timeout`, or absent.
   */
  "plugins.runPackage": { args: { operation: PackageOperation; source: string }; result: { ok: true } | { ok: false; errorCode?: string; message: string; isChanged: boolean } };
  /** `reviewed`: the fingerprint of the edited skill the user agreed to replace. */
  "plugins.installBundled": { args: { name: string; updateOnly?: boolean; reviewed?: string }; result: Done };
  "plugins.removeBundled": { args: { name: string }; result: Done };
  "plugins.ensureSubagentSkills": { args: Record<string, never>; result: { isChanged: boolean } };
  /** No comparison: one of the folders cannot be read. */
  "plugins.compareSkill": { args: { name: string }; result: { comparison?: SkillComparison } };
  "plugins.keepRecommendation": { args: { recommendationId: string }; result: Done };
  "plugins.projectFolders": { args: Record<string, never>; result: { folders: string[] } };
  /** With `folder`, also what that project folder adds. */
  "plugins.listResources": { args: { folder?: string }; result: PluginResourceListing };
  "plugins.setResourceEnabled": { args: { kind: "extension" | "skill"; id: string; enabled: boolean }; result: Done };
  /** These four take only paths that a listing or a conflict named; anything else is refused with `notListed`. */
  "plugins.trash": { args: { path: string }; result: Done };
  "plugins.isFolder": { args: { path: string }; result: { isFolder: boolean } };
  "plugins.openFolder": { args: { path: string }; result: Done };
  "plugins.reveal": { args: { path: string }; result: Done };
  /** The installed `SKILL.md` in the user's editor. */
  "plugins.openSkill": { args: { name: string }; result: Done };
  /** Applies the changes to the conversations once more. The outcome is in the topic. */
  "plugins.reload": { args: Record<string, never>; result: Done };
  /** Each answers with the whole state after it, or is refused with the daemon's code (`name_taken`, ...). */
  "subagents.read": { args: Record<string, never>; result: SubagentsState };
  "subagents.setEnabled": { args: { enabled: boolean }; result: SubagentsState };
  "subagents.saveRole": { args: RoleSave; result: SubagentsState };
  "subagents.deleteRole": { args: { name: string }; result: SubagentsState };
  "subagents.restoreRole": { args: { name: string }; result: SubagentsState };
}
