import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, readFile, readlink, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { renameWithRetry } from "../../platform/atomic-file.js";
import { folderKey } from "../../platform/paths.js";
import type { BundledPluginState, PluginCatalogErrorCode } from "../plugin-catalog-protocol.js";
import { INSTALL_METADATA_FILE, readFingerprint, readPluginFiles, type PluginFile, type PluginFilesKind } from "./plugin-files.js";

/**
 * The extension and the skills that ship with Picky (`PickyExtensionInstaller`, `PickySkillInstaller`): copied into the user's Pi folder when
 * the user asks for one, each with a small metadata file that names the bundled content it was made from. The file is the Mac app's, so
 * either side can update or remove what the other installed. A folder without it is the user's own and is never touched.
 */
export interface BundledPluginsOptions {
  /** The folder that holds `pi-skills` and `pi-extensions`. */
  resourcesDir: string;
  agentDir: string;
  /** Written into the metadata: which build made the copy. */
  buildLabel: string;
  now?: () => Date;
  /** For tests. */
  rename?: (from: string, to: string) => Promise<void>;
}

export interface BundledPlugin {
  name: string;
  kind: PluginFilesKind;
}

export class PluginCatalogError extends Error {
  constructor(readonly code: PluginCatalogErrorCode, message: string) {
    super(message);
  }
}

export interface InstallOptions {
  /** Refuse unless Picky's own copy is still there. */
  updateOnly?: boolean;
  /** The fingerprint of the edited skill that may be replaced. */
  reviewed?: string;
}

const FOLDERS: Readonly<Record<PluginFilesKind, { resources: string; agent: string }>> = {
  skill: { resources: "pi-skills", agent: "skills" },
  extension: { resources: "pi-extensions", agent: "extensions" },
};
const CHANGED_MESSAGE = "The skill changed. Review it before updating.";

type Status = Pick<BundledPluginState, "state" | "target" | "reason">;

export class BundledPlugins {
  private readonly rename: (from: string, to: string) => Promise<void>;

  constructor(private readonly options: BundledPluginsOptions) {
    this.rename = options.rename ?? renameWithRetry;
  }

  async read(plugin: BundledPlugin): Promise<BundledPluginState> {
    const status = await this.status(plugin);
    const edited = plugin.kind === "skill" && status.state === "outdated" ? await this.editedFingerprint(plugin) : undefined;
    return { ...plugin, ...status, ...(edited === undefined ? {} : { modifiedSkill: { fingerprint: edited } }) };
  }

  async install(plugin: BundledPlugin, { updateOnly = false, reviewed }: InstallOptions = {}): Promise<void> {
    const { name, kind } = plugin;
    const [source, target] = [await this.bundledFolder(plugin), this.installedFolder(plugin)];
    if (source === undefined) throw missing(plugin);
    const fingerprint = await readFingerprint(source, kind);
    if (fingerprint === undefined) throw new PluginCatalogError("bundledPluginFailed", `Failed to install '${name}': Failed to read bundled ${kind} at ${source}`);
    const before = await this.status(plugin);
    if (kind === "skill" && (updateOnly || reviewed !== undefined) && before.state !== "outdated" && before.state !== "installed") throw changed(name);
    if (before.state === "installed") return;
    refuseForeign(name, before);

    const staging = hiddenSibling(target, "installing");
    try {
      await mkdir(path.dirname(target), { recursive: true });
      await cp(source, staging, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
      await this.writeMetadata(staging, kind, fingerprint);
      // The copy took a moment: look again right before the old one goes.
      const latest = await this.status(plugin);
      if (latest.state === "installed") return;
      if (latest.state !== before.state) throw changed(name);
      if (kind === "skill" && latest.state === "outdated" && !(await isAsExpected(target, reviewed))) throw changed(name);
      await this.publish(staging, target, latest.state !== "notInstalled");
    } catch (error) {
      throw failed("install", name, error);
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async remove(plugin: BundledPlugin): Promise<void> {
    const { name } = plugin;
    const [status, target] = [await this.status(plugin, { evenIfNotBundled: true }), this.installedFolder(plugin)];
    if (status.state === "notInstalled") throw new PluginCatalogError("bundledPluginNotInstalled", `'${name}' is not currently installed.`);
    if (status.state === "developerOverride") throw new PluginCatalogError("bundledPluginNotManaged", `Refusing to remove '${name}': Symlink points to ${status.target}; not a Picky-managed install.`);
    if (status.state === "conflict") throw new PluginCatalogError("bundledPluginNotManaged", `Refusing to remove '${name}': ${status.reason}`);
    // Moved aside first: Windows refuses that while a file in the folder is open, and then nothing is lost, where deleting would stop half way.
    const aside = hiddenSibling(target, "removing");
    try {
      await this.rename(target, aside);
    } catch (error) {
      throw failed("remove", name, error);
    }
    await rm(aside, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }

  /** Installs what is missing and updates what nobody edited. A user's own folder is left alone, and a failure is only logged. */
  async ensure(plugins: readonly BundledPlugin[], log: (name: string, error: unknown) => void): Promise<string[]> {
    const names: string[] = [];
    for (const plugin of plugins) {
      const { state } = await this.status(plugin);
      if (state !== "notInstalled" && state !== "outdated") continue;
      try {
        await this.install(plugin);
        names.push(plugin.name);
      } catch (error) {
        log(plugin.name, error);
      }
    }
    return names;
  }

  /** Updates installed skills nobody edited; the edited ones wait for the user. `isComplete` is false when one has to be tried again. */
  async updateUnedited(plugins: readonly BundledPlugin[], log: (name: string, error: unknown) => void): Promise<{ names: string[]; isComplete: boolean }> {
    const names: string[] = [];
    let isComplete = true;
    for (const plugin of plugins) {
      const { state, modifiedSkill } = await this.read(plugin);
      if (state !== "outdated") continue;
      if (modifiedSkill) {
        if (modifiedSkill.fingerprint === null) isComplete = false;
        continue;
      }
      try {
        await this.install(plugin, { updateOnly: true });
        names.push(plugin.name);
      } catch (error) {
        isComplete = false;
        log(plugin.name, error);
      }
    }
    return { names, isComplete };
  }

  /** Both folders of a skill, or undefined for one that cannot be read. */
  async files(plugin: BundledPlugin): Promise<{ installed?: PluginFile[]; bundled?: PluginFile[] }> {
    const source = await this.bundledFolder(plugin);
    if (source === undefined) throw missing(plugin);
    const [installed, bundled] = await Promise.all([readPluginFiles(this.installedFolder(plugin), plugin.kind), readPluginFiles(source, plugin.kind)]);
    return { ...(installed ? { installed } : {}), ...(bundled ? { bundled } : {}) };
  }

  private async writeMetadata(folder: string, kind: PluginFilesKind, fingerprint: string): Promise<void> {
    const installedAt = (this.options.now?.() ?? new Date()).toISOString().replace(/\.\d+Z$/, "Z");
    await writeFile(path.join(folder, INSTALL_METADATA_FILE[kind]), JSON.stringify({ appBuildLabel: this.options.buildLabel, fingerprint, installedAt, managedBy: "picky" }, null, 2));
  }

  private installedFolder({ name, kind }: BundledPlugin): string {
    return path.join(this.options.agentDir, FOLDERS[kind].agent, name);
  }

  private async bundledFolder({ name, kind }: BundledPlugin): Promise<string | undefined> {
    const folder = path.join(this.options.resourcesDir, FOLDERS[kind].resources, name);
    return (await isThere(kind === "skill" ? path.join(folder, "SKILL.md") : folder)) ? folder : undefined;
  }

  /** Undefined: nobody edited it. Null: it cannot be read, so it must not be replaced. */
  private async editedFingerprint(plugin: BundledPlugin): Promise<string | null | undefined> {
    const target = this.installedFolder(plugin);
    const [original, current] = await Promise.all([readMetadata(target, plugin.kind), readFingerprint(target, plugin.kind)]);
    return original !== undefined && original === current ? undefined : (current ?? null);
  }

  private async status(plugin: BundledPlugin, { evenIfNotBundled = false } = {}): Promise<Status> {
    const [source, target] = [await this.bundledFolder(plugin), this.installedFolder(plugin)];
    if (source === undefined && !evenIfNotBundled) return { state: "bundleMissing" };
    const link = await readlink(target).catch(() => undefined);
    if (link !== undefined) {
      const destination = path.resolve(path.dirname(target), link);
      if (source !== undefined && linkKey(destination) === linkKey(source)) return { state: "legacySymlink" };
      return (await isThere(destination)) ? { state: "developerOverride", target: link } : { state: "conflict", reason: `Dangling symlink to ${link}.` };
    }
    const found = await lstat(target).catch(() => undefined);
    if (!found) return { state: "notInstalled" };
    if (!found.isDirectory()) return { state: "conflict", reason: `Non-directory file at ${target}.` };
    const original = await readMetadata(target, plugin.kind);
    if (original === undefined) return { state: "conflict", reason: `Custom directory at ${target}.` };
    return { state: source !== undefined && original === (await readFingerprint(source, plugin.kind)) ? "installed" : "outdated" };
  }

  /** Node cannot swap two folders in one step, so the old copy waits beside the new one until that is in place, and comes back when it fails. */
  private async publish(staging: string, target: string, isReplacing: boolean): Promise<void> {
    if (!isReplacing) return this.rename(staging, target);
    const backup = hiddenSibling(target, "backup");
    await this.rename(target, backup);
    try {
      await this.rename(staging, target);
    } catch (error) {
      // If somebody took the place meanwhile, this fails too and the backup stays: neither copy is overwritten.
      await this.rename(backup, target);
      throw error;
    }
    await rm(backup, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
}

const isThere = (file: string): Promise<boolean> => stat(file).then(() => true, () => false);
const hiddenSibling = (target: string, purpose: string): string => path.join(path.dirname(target), `.${path.basename(target)}.${purpose}-${randomUUID()}`);
/** `/private/var` and `/var` are one place on macOS, where a link may name either. */
const linkKey = (folder: string): string => folderKey(folder).replace(/^\/private(?=\/)/, "");
const missing = ({ name, kind }: BundledPlugin): PluginCatalogError => new PluginCatalogError("bundledPluginMissing", `Bundled pi-${kind} '${name}' is not present in this Picky build.`);
const changed = (name: string): PluginCatalogError => new PluginCatalogError("bundledPluginChanged", `Cannot install '${name}': ${CHANGED_MESSAGE}`);
function failed(action: "install" | "remove", name: string, error: unknown): PluginCatalogError {
  return error instanceof PluginCatalogError ? error : new PluginCatalogError("bundledPluginFailed", `Failed to ${action} '${name}': ${error instanceof Error ? error.message : String(error)}`);
}

function refuseForeign(name: string, { state, target, reason }: Status): void {
  if (state === "developerOverride") throw new PluginCatalogError("bundledPluginConflict", `Cannot install '${name}': Symlink already points to ${target}; leaving developer override in place.`);
  if (state === "conflict") throw new PluginCatalogError("bundledPluginConflict", `Cannot install '${name}': ${reason}`);
}

/** Whether an installed skill is still the text that was reviewed, or, when nobody reviewed one, what Picky installed. */
async function isAsExpected(folder: string, reviewed: string | undefined): Promise<boolean> {
  const current = await readFingerprint(folder, "skill");
  return current !== undefined && current === (reviewed ?? (await readMetadata(folder, "skill")));
}

async function readMetadata(folder: string, kind: PluginFilesKind): Promise<string | undefined> {
  try {
    const metadata = JSON.parse(await readFile(path.join(folder, INSTALL_METADATA_FILE[kind]), "utf8")) as { managedBy?: unknown; fingerprint?: unknown } | null;
    return metadata?.managedBy === "picky" && typeof metadata.fingerprint === "string" && metadata.fingerprint !== "" ? metadata.fingerprint : undefined;
  } catch {
    return undefined;
  }
}
