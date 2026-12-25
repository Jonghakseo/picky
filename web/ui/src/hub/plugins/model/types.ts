/** The page's data as the daemon sends it, and what it asks for. */
import type { EventEnvelope } from "@src/protocol";
import type { Failure, Result } from "../shared/result";
import type { ReadonlySignal } from "@preact/signals";
import type { SkillComparison } from "@src/host/plugin-catalog-protocol";
import type { PluginActivity, PluginHost, ResourceKind } from "./catalog";
import type { SubagentsPort } from "./subagents";

type Event<T extends EventEnvelope["type"]> = Extract<EventEnvelope, { type: T }>;
export type PluginResource = Event<"pluginResourceList">["resources"][number];
export type PackageOperation = Event<"packageOperationCompleted">["operation"];
export type PackageErrorCode = NonNullable<Event<"packageOperationCompleted">["errorCode"]>;
export type ResourceErrorCode = NonNullable<Event<"pluginResourceOperationCompleted">["errorCode"]>;

export interface ResourceListing {
  agentDir?: string;
  resources: readonly PluginResource[];
  /** What the asked project folder adds. */
  folder?: { path: string; resources: readonly PluginResource[] };
}

/** `changed`: the operation failed after files had already changed. */
export type PackageResult = { ok: true; value: void } | { ok: false; failure: Failure<PackageErrorCode>; changed?: boolean };

export interface PluginsPort {
  /** The catalog and what follows from the disk, updates, and second copies. What a request changed is here before its answer. */
  host: ReadonlySignal<PluginHost>;
  /** Has the Host read the disk again. */
  refresh(): Promise<Result>;
  /** What the cards show now: it decides which plugins and advice stay in the list. */
  setActivity(activity: PluginActivity): void;
  /** Puts missing subagent skills in place. True when files changed. */
  ensureSubagentSkills(): Promise<boolean>;
  runPackage(operation: PackageOperation, source: string): Promise<PackageResult>;
  checkUpdates(): Promise<Result>;
  inspectConflicts(): Promise<Result>;
  /** `reviewed`: the edited text the user agreed to replace. The Host refuses when it is another one now. */
  installBundled(name: string, options: { updateOnly: boolean; reviewed?: string }): Promise<Result>;
  removeBundled(name: string): Promise<Result>;
  /** A bundled feature is a core setting, not files. */
  setFeature(setting: string, isOn: boolean): Promise<Result>;
  compareSkill(name: string): Promise<SkillComparison | undefined>;
  /** False when the installed `SKILL.md` could not be opened. */
  openSkill(name: string): Promise<boolean>;
  listResources(folder: string | undefined): Promise<Result<ResourceListing>>;
  setResourceEnabled(kind: ResourceKind, id: string, isEnabled: boolean): Promise<Result<void, ResourceErrorCode>>;
  isFolder(path: string): Promise<boolean>;
  moveToTrash(path: string): Promise<Result>;
  /** Folders that add their own Pi resources. */
  projectFolders(): Promise<readonly string[]>;
  /** Opens a folder in the file manager; `reveal` selects the item in its folder. */
  open(path: string): void;
  reveal(path: string): void;
  keepRecommendation(id: string): void;
  subagents: SubagentsPort;
}

export interface PluginsOptions {
  /** `~` in paths. Read at every drawing: a page may learn it late. */
  home?: string;
  mainAgentName?: () => string;
  now?: () => number;
}
