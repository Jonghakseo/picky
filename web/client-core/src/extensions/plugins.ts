/**
 * The plugin catalog and what may be done with each plugin. The Host keeps the list and reads the disk; what follows from an update, a
 * second copy, or a card that is busy is decided with the Host's own function (`decidePlugins`), so nothing is asked again for it.
 */
import { homedir } from "node:os";
import { decidePlugins, type DecisionInput } from "@src/host/plugins/decisions";
import { packageIdentity } from "@src/host/plugins/package-source";
import type { PluginCatalogResult } from "@src/host/plugin-catalog-protocol";
import type { HostClient, HostCommand } from "../host/host-client";
import { requestReply } from "../host/request-reply";
import type { PackageConflict, PluginActivity, PluginResourceListing, PluginsState } from "../page/protocol-plugins";
import type { PluginReload } from "./plugin-reload";

const READ_TIMEOUT_MS = 30_000;

export interface PluginsOptions {
  host: Pick<HostClient, "request">;
  language(): string;
  onChanged(): void;
}

export class Plugins {
  private catalog: PluginsState["catalog"] = null;
  /** What the Host read from the disk last. */
  private installed?: Pick<DecisionInput, "packages" | "bundled">;
  private states: PluginsState["states"] = null;
  private updates: PluginsState["updates"] = null;
  private conflicts: PackageConflict[] = [];
  private activity?: PluginActivity;
  private kept: string[] = [];
  private reads = 0;
  private inspections = 0;
  private wanted = false;
  /** Every path the Host named: a page may open, show, or move only these. */
  private readonly paths = new Set<string>();
  private agentDir?: string;

  constructor(private readonly options: PluginsOptions, readonly reload: PluginReload) {}

  state(): PluginsState {
    return { home: homedir(), catalog: this.catalog, states: this.states, updates: this.updates, conflicts: this.conflicts, reload: this.reload.state() };
  }

  /** Whether somebody ever looked, so that a new connection reads again. */
  get isWanted(): boolean {
    return this.wanted;
  }

  /** The newest of several answers counts. */
  async refresh(): Promise<void> {
    this.wanted = true;
    const read = (this.reads += 1);
    const { catalog } = await this.ask({ type: "getPluginCatalog" }, "catalog");
    const { states } = await this.ask({ type: "readPluginStates", language: this.options.language() }, "states");
    if (read !== this.reads) return;
    this.catalog = catalog;
    this.installed = {
      packages: Object.fromEntries(states.plugins.flatMap(({ id, installedSource, isPinned, version }) => (installedSource === undefined ? [] : [[id, { source: installedSource, isPinned, ...(version === undefined ? {} : { version }) }]]))),
      bundled: states.plugins.flatMap(({ bundled }) => (bundled ? [bundled] : [])),
    };
    this.decide();
  }

  /** Asks the Host's catalog service and gives the answer of that kind. */
  async ask<K extends PluginCatalogResult["kind"]>(command: HostCommand, kind: K, timeoutMs = READ_TIMEOUT_MS): Promise<Extract<PluginCatalogResult, { kind: K }>> {
    const frame = await requestReply(this.options.host, command, "pluginCatalogResult", timeoutMs, { endsWithReply: true });
    const result = frame.result as PluginCatalogResult;
    if (result.kind !== kind) throw new Error(`The Host answered ${command.type} with ${result.kind}.`);
    return result as Extract<PluginCatalogResult, { kind: K }>;
  }

  keptChanged(kept: string[]): void {
    this.kept = kept;
    this.decide();
  }

  setActivity(activity: PluginActivity): void {
    this.activity = activity;
    this.decide();
  }

  setUpdates(updates: NonNullable<PluginsState["updates"]>): void {
    this.updates = updates;
    this.decide();
  }

  /** The package was changed: what was known about a newer version is history. */
  packageChanged(source: string): void {
    if (this.updates) this.updates = { ...this.updates, sources: this.updates.sources.filter((other) => packageIdentity(other) !== packageIdentity(source)) };
    this.decide();
  }

  /** The plugins whose tools and skills the daemon can look for elsewhere. */
  checkedSources(): string[] {
    return (this.catalog?.plugins ?? []).filter(({ checksDuplicates }) => checksDuplicates).map(({ source }) => source);
  }

  /** Of two looks at once the later one's answer counts. */
  beginInspection(): (conflicts: PackageConflict[]) => void {
    const inspection = (this.inspections += 1);
    return (conflicts) => { if (inspection === this.inspections) this.setConflicts(conflicts); };
  }

  private setConflicts(conflicts: PackageConflict[]): void {
    this.conflicts = conflicts;
    for (const { ownerPath, removal } of conflicts) {
      this.paths.add(ownerPath);
      if (removal?.kind === "trash") this.paths.add(removal.path);
    }
    this.decide();
  }

  noteListing({ agentDir, resources, folder }: PluginResourceListing): void {
    this.agentDir = agentDir;
    for (const { path, baseDir, trashPath } of [...resources, ...(folder?.resources ?? [])]) for (const named of [path, baseDir, trashPath]) if (named !== undefined) this.paths.add(named);
    if (folder) this.paths.add(folder.path);
  }

  isListed(path: string): boolean {
    return this.paths.has(path);
  }

  /** Pi's own folder, once a listing named it. */
  get agentFolder(): string | undefined {
    return this.agentDir;
  }

  private decide(): void {
    if (this.catalog && this.installed) {
      this.states = decidePlugins(this.catalog, { ...this.installed, language: this.options.language(), updates: this.updates?.sources ?? [], conflicts: this.conflicts, kept: this.kept, ...(this.activity ? { activity: this.activity } : {}) });
    }
    this.options.onChanged();
  }
}
