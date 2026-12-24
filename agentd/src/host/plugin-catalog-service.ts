import type { LogField } from "../local-log.js";
import type { BundledPluginState, PluginCatalogCommand, PluginCatalogErrorCode, PluginCatalogResult } from "./plugin-catalog-protocol.js";
import type { PluginCatalogSnapshot, PluginCatalogStore } from "./plugin-catalog-store.js";
import { PluginCatalogError, type BundledPlugin, type BundledPlugins } from "./plugins/bundled-plugins.js";
import { PLUGIN_CATALOG } from "./plugins/catalog-data.js";
import { decidePlugins } from "./plugins/decisions.js";
import { gmailSetup } from "./plugins/gmail-setup.js";
import { readInstalledPackages } from "./plugins/installed-packages.js";
import { fingerprintOf } from "./plugins/plugin-files.js";
import { projectFolders } from "./plugins/project-folders.js";
import { trashResource } from "./plugins/resource-trash.js";
import { compareSkillFiles } from "./plugins/skill-comparison.js";

/** One session connection that registered `pluginCatalog`: what the service sends it. */
export interface PluginCatalogClient {
  sendPluginCatalogSnapshot(snapshot: PluginCatalogSnapshot, commandId?: string): void;
  sendPluginCatalogResult(commandId: string, result: PluginCatalogResult): void;
  sendPluginFilesChanged(names: readonly string[]): void;
  ackPluginCatalogCommand(commandId: string): void;
  failPluginCatalogCommand(commandId: string, code: PluginCatalogErrorCode, message: string): void;
}

export interface PluginCatalogServiceOptions {
  store: PluginCatalogStore;
  bundled: BundledPlugins;
  agentDir: string;
  /** Core settings of the primary daemon, where a bundled feature is switched. Undefined while they cannot be read. */
  readCoreSettings: () => Promise<Record<string, unknown> | undefined>;
  /** The Pickle folders the Host keeps. */
  readFolders: () => { pinned: readonly string[]; recent: readonly string[] };
  home?: string;
  moveToTrash?: (file: string) => Promise<void>;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

const SHIPPED = PLUGIN_CATALOG.plugins.filter(({ bundled }) => bundled !== undefined);
const FILE_PLUGINS: readonly BundledPlugin[] = SHIPPED.flatMap(({ id, bundled }) => (bundled === "skill" || bundled === "extension" ? [{ name: id, kind: bundled }] : []));
const SUBAGENT_SKILLS: readonly BundledPlugin[] = PLUGIN_CATALOG.subagentSkills.map((name) => ({ name, kind: "skill" }));

const QUESTIONS = ["getPluginCatalog", "getGmailSetup", "readPluginStates", "compareBundledSkill", "listPluginProjectFolders"] as const;
/** A command that changes nothing. */
type Question = Extract<PluginCatalogCommand, { type: (typeof QUESTIONS)[number] }>;
const isQuestion = (command: PluginCatalogCommand): command is Question => (QUESTIONS as readonly string[]).includes(command.type);

/**
 * The Host's keeper of the plugin catalog: decides what may be done with each plugin, installs and removes what ships with Picky, and keeps
 * the pages' choices. Whatever changes something runs one at a time; a question is answered at once.
 */
export class PluginCatalogService {
  private readonly clients = new Set<PluginCatalogClient>();
  private published = -1;
  private tail: Promise<void> = Promise.resolve();
  /** Files the Host changed when no client was there to hear of it. */
  private unannounced: string[] = [];

  constructor(private readonly options: PluginCatalogServiceOptions) {}

  attach(client: PluginCatalogClient): void {
    if (this.clients.has(client)) return;
    this.clients.add(client);
    const snapshot = this.options.store.snapshot();
    if (this.published < 0) this.published = snapshot.revision;
    client.sendPluginCatalogSnapshot(snapshot);
    if (this.unannounced.length > 0) client.sendPluginFilesChanged(this.unannounced);
    this.unannounced = [];
  }

  detach(client: PluginCatalogClient): void {
    this.clients.delete(client);
  }

  async handle(client: PluginCatalogClient, command: PluginCatalogCommand): Promise<void> {
    try {
      if (isQuestion(command)) client.sendPluginCatalogResult(command.id, await this.answer(command));
      else await this.serialize(() => this.change(client, command));
    } catch (error) {
      const known = error instanceof PluginCatalogError ? error : undefined;
      // The message may hold a path, which stays out of the log.
      this.options.log?.("plugin catalog command failed", { command: command.type, code: known?.code ?? "pluginCatalogFailed", ...(known ? {} : { error: errorText(error) }) });
      client.failPluginCatalogCommand(command.id, known?.code ?? "pluginCatalogFailed", known?.message ?? "The plugin request could not be finished.");
    }
  }

  /**
   * What the Mac app does when it starts: puts missing subagent skills in place, and once per build updates the installed skills nobody
   * edited. A skill that cannot be read or replaced now is tried again on the next start. Only for a Host without the Mac app beside it.
   */
  maintainSkills(build: string): Promise<void> {
    return this.serialize(async () => {
      const { store, bundled, agentDir } = this.options;
      const names = await bundled.ensure(SUBAGENT_SKILLS, this.logSkipped);
      if (build !== "" && store.updatedBuild(agentDir) !== build) {
        const updated = await bundled.updateUnedited(FILE_PLUGINS.filter(({ kind }) => kind === "skill"), this.logSkipped);
        names.push(...updated.names);
        if (updated.isComplete) await store.noteUpdated(agentDir, build);
      }
      this.announceFiles(names);
    }).catch((error: unknown) => this.options.log?.("plugin skills were not maintained", { error: errorText(error) }));
  }

  private async answer(command: Question): Promise<PluginCatalogResult> {
    switch (command.type) {
      case "getPluginCatalog": return { kind: "catalog", catalog: PLUGIN_CATALOG };
      case "getGmailSetup": return { kind: "gmailSetup", setup: gmailSetup(command.language) };
      case "readPluginStates": return this.readStates(command);
      case "compareBundledSkill": return this.compare(command.name);
      case "listPluginProjectFolders": {
        const { pinned, recent } = this.options.readFolders();
        return { kind: "projectFolders", folders: await projectFolders([command.defaultFolder ?? "", ...pinned, ...recent], this.options.home) };
      }
    }
  }

  private async change(client: PluginCatalogClient, command: Exclude<PluginCatalogCommand, Question>): Promise<void> {
    const { store, bundled } = this.options;
    switch (command.type) {
      case "installBundledPlugin":
      case "removeBundledPlugin": {
        const plugin = filePlugin(command.name);
        const before = await bundled.read(plugin);
        if (command.type === "removeBundledPlugin") await bundled.remove(plugin);
        else await bundled.install(plugin, { ...(command.updateOnly === undefined ? {} : { updateOnly: command.updateOnly }), ...(command.reviewed === undefined ? {} : { reviewed: command.reviewed }) });
        const after = await bundled.read(plugin);
        if (before.state !== after.state) this.announceFiles([plugin.name], client);
        client.sendPluginCatalogResult(command.id, { kind: "bundled", bundled: after });
        return;
      }
      case "ensureSubagentSkills": {
        const names = await bundled.ensure(SUBAGENT_SKILLS, this.logSkipped);
        this.announceFiles(names, client);
        client.sendPluginCatalogResult(command.id, { kind: "changedFiles", names });
        return;
      }
      case "trashPluginResource":
        await trashResource(command.path, this.options.moveToTrash);
        client.ackPluginCatalogCommand(command.id);
        return;
      case "keepPluginRecommendation":
        if (!PLUGIN_CATALOG.recommendations.some(({ id }) => id === command.recommendationId)) throw new PluginCatalogError("pluginRecommendationUnknown", "Picky has no such recommendation.");
        await store.keep([command.recommendationId]);
        break;
      case "seedKeptPluginRecommendations": await store.seedKept(command.recommendationIds); break;
      case "rememberConnectors": await store.rememberConnectors(command.connectors); break;
    }
    this.publish(client, command.id);
    client.ackPluginCatalogCommand(command.id);
  }

  private async readStates({ language, updates, conflicts, activity }: Extract<PluginCatalogCommand, { type: "readPluginStates" }>): Promise<PluginCatalogResult> {
    const { agentDir, bundled, store } = this.options;
    const [packages, files, features] = await Promise.all([
      readInstalledPackages(agentDir, PLUGIN_CATALOG.plugins.filter((plugin) => plugin.bundled === undefined)),
      Promise.all(FILE_PLUGINS.map((plugin) => bundled.read(plugin))),
      this.readFeatures(),
    ]);
    return { kind: "states", states: decidePlugins(PLUGIN_CATALOG, { packages, bundled: [...files, ...features], language, kept: store.snapshot().keptRecommendations, ...(updates ? { updates } : {}), ...(conflicts ? { conflicts } : {}), ...(activity ? { activity } : {}) }) };
  }

  /** A feature whose setting cannot be read is left out rather than shown as off. */
  private async readFeatures(): Promise<BundledPluginState[]> {
    const settings = await this.options.readCoreSettings().catch(() => undefined);
    return SHIPPED.flatMap(({ id, setting }): BundledPluginState[] => {
      const isOn = setting === undefined ? undefined : settings?.[setting];
      return typeof isOn === "boolean" ? [{ name: id, kind: "feature", state: isOn ? "installed" : "notInstalled" }] : [];
    });
  }

  private async compare(name: string): Promise<PluginCatalogResult> {
    const { installed, bundled } = await this.options.bundled.files(filePlugin(name, "skill"));
    return {
      kind: "comparison",
      ...(installed ? { fingerprint: fingerprintOf(installed) } : {}),
      ...(installed && bundled ? { comparison: await compareSkillFiles(installed, bundled) } : {}),
    };
  }

  /** Everyone attached gets a snapshot newer than their last one; the client that asked always gets its own copy. */
  private publish(origin: PluginCatalogClient, commandId: string): void {
    const snapshot = this.options.store.snapshot();
    const isNewer = snapshot.revision > this.published;
    if (isNewer) this.published = snapshot.revision;
    for (const client of [...this.clients]) {
      if (client === origin) client.sendPluginCatalogSnapshot(snapshot, commandId);
      else if (isNewer) client.sendPluginCatalogSnapshot(snapshot);
    }
  }

  private announceFiles(names: readonly string[], origin?: PluginCatalogClient): void {
    if (names.length === 0) return;
    if (!origin && this.clients.size === 0) this.unannounced = [...names];
    for (const client of [...this.clients]) if (client !== origin) client.sendPluginFilesChanged(names);
  }

  private readonly logSkipped = (name: string, error: unknown): void => this.options.log?.("plugin skill skipped", { name, code: error instanceof PluginCatalogError ? error.code : "failed" });

  private serialize(work: () => Promise<void>): Promise<void> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }
}

/** Only names Picky ships reach the disk. */
function filePlugin(name: string, kind?: BundledPlugin["kind"]): BundledPlugin {
  const plugin = [...FILE_PLUGINS, ...SUBAGENT_SKILLS].find((other) => other.name === name && (kind === undefined || other.kind === kind));
  if (!plugin) throw new PluginCatalogError("bundledPluginUnknown", `Picky ships no files for '${name}'.`);
  return plugin;
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
