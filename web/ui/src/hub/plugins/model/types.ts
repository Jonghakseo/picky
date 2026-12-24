/** The page's data as the daemon sends it, and what it asks for. */
import type { EventEnvelope } from "@src/protocol";
import type { Failure, Result } from "../shared/result";
import type { BundledKind, CatalogPlugin, ResourceKind } from "./catalog";
import type { SkillComparison } from "./comparison";
import type { PackageFiles } from "./source";
import type { SubagentsPort } from "./subagents";

type Event<T extends EventEnvelope["type"]> = Extract<EventEnvelope, { type: T }>;
export type PluginResource = Event<"pluginResourceList">["resources"][number];
export type PackageConflict = Event<"packageConflicts">["conflicts"][number];
export type PackageOperation = Event<"packageOperationCompleted">["operation"];
export type PackageErrorCode = NonNullable<Event<"packageOperationCompleted">["errorCode"]>;
export type ResourceErrorCode = NonNullable<Event<"pluginResourceOperationCompleted">["errorCode"]>;

export interface ResourceListing {
  agentDir?: string;
  resources: readonly PluginResource[];
  /** What the asked project folder adds. */
  folder?: { path: string; resources: readonly PluginResource[] };
}

export interface PackageUpdates {
  sources: readonly string[];
  latestVersions: Readonly<Record<string, string>>;
}

/** `changed`: the operation failed after files had already changed. */
export type PackageResult = { ok: true; value: void } | { ok: false; failure: Failure<PackageErrorCode>; changed?: boolean };

export type BundledStatus =
  | { state: "bundleMissing" | "notInstalled" | "installed" | "outdated" | "legacySymlink" }
  | { state: "developerOverride"; target: string }
  | { state: "conflict"; reason: string };

/** A bundled skill the user edited. `fingerprint` names the text that was reviewed; null when the folder cannot be verified. */
export interface SkillRevision {
  fingerprint: string | null;
}

export interface BundledRow {
  name: string;
  kind: BundledKind;
  status: BundledStatus;
  modifiedSkill?: SkillRevision;
}

export interface PluginsPort {
  readPackages(): Promise<PackageFiles>;
  readBundled(): Promise<readonly BundledRow[]>;
  /** Puts missing subagent skills in place. True when files changed. */
  ensureSubagentSkills(): Promise<boolean>;
  runPackage(operation: PackageOperation, source: string): Promise<PackageResult>;
  checkUpdates(): Promise<Result<PackageUpdates>>;
  inspectConflicts(sources: readonly string[]): Promise<Result<readonly PackageConflict[]>>;
  /** `reviewed`: the edited text the user agreed to replace. The Host refuses when it is another one now. */
  installBundled(name: string, options: { updateOnly: boolean; reviewed?: string }): Promise<Result>;
  removeBundled(name: string): Promise<Result>;
  /** A bundled feature is a setting, not files. */
  setFeature(name: string, isOn: boolean): Promise<Result>;
  compareSkill(name: string): Promise<SkillComparison | undefined>;
  /** False when the installed `SKILL.md` could not be opened. */
  openSkill(name: string): Promise<boolean>;
  listResources(folder: string | undefined): Promise<Result<ResourceListing>>;
  setResourceEnabled(kind: ResourceKind, id: string, isEnabled: boolean): Promise<Result<void, ResourceErrorCode>>;
  isFolder(path: string): Promise<boolean>;
  moveToTrash(path: string): Promise<Result>;
  /** Folders that add their own Pi resources (`projectFolders` in folders.ts). */
  projectFolders(): Promise<readonly string[]>;
  /** Opens a folder in the file manager; `reveal` selects the item in its folder. */
  open(path: string): void;
  reveal(path: string): void;
  keepRecommendations(ids: readonly string[]): void;
  subagents: SubagentsPort;
}

export interface PluginsOptions {
  /** `~` in paths. */
  home?: string;
  kept?: readonly string[];
  catalog?: readonly CatalogPlugin[];
  mainAgentName?: () => string;
  now?: () => number;
}
