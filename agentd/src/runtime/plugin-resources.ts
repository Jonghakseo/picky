/**
 * The Hub's installed plugin list: every extension and skill Pi loads from the user's agent
 * directory (packages and local folders), plus the resources a project folder adds. Listing uses
 * Pi's own static resolution, so it never installs packages or runs extension code; a live
 * session snapshot adds what actually loaded. Turning a resource on or off writes the same
 * `+path`/`-path` override entries as `pi config`, then re-resolves to confirm Pi applied it.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { DefaultPackageManager, parseFrontmatter, SettingsManager, type AgentSession, type ResolvedResource } from "@earendil-works/pi-coding-agent";
import { toForwardSlashes } from "../platform/paths.js";
import type { RuntimeLoadedResources } from "./types.js";

export type PluginResourceKind = "extension" | "skill";
export type PluginResourceRemoval = "package" | "trash" | "none";

export interface PluginResource {
  /** `package:<source>` or `local:<entry path>`; unique per kind within one listing. */
  id: string;
  kind: PluginResourceKind;
  origin: "package" | "local";
  scope: "user" | "project";
  /** Configured package source, or Pi's `auto` / `local` marker for folder resources. */
  source: string;
  name: string;
  packageName?: string;
  version?: string;
  description?: string;
  /** Package root, extension folder or file, or skill folder. */
  path: string;
  /** The `extensions` / `skills` folder a local resource lives in, for grouping. */
  baseDir?: string;
  /** True when Pi loads at least one of the resource's entries. */
  enabled: boolean;
  skills: string[];
  tools: string[];
  commands: string[];
  events: string[];
  loadError?: string;
  /** The skill Pi uses instead of this one because they share a name. */
  shadowedBy?: { name: string; path: string };
  removal: PluginResourceRemoval;
  /** Set only for auto-discovered folders directly inside a known resource folder. */
  trashPath?: string;
}

export interface PluginResourceListing {
  agentDir: string;
  /** A live session snapshot was available, so load errors and registrations are current. */
  live: boolean;
  resources: PluginResource[];
  folder?: { path: string; resources: PluginResource[] };
}

export type PluginResourceErrorCode = "notFound" | "unchanged";

export class PluginResourceError extends Error {
  constructor(readonly code: PluginResourceErrorCode, message: string) {
    super(message);
    this.name = "PluginResourceError";
  }
}

type ResolvedResources = { extensions: ResolvedResource[]; skills: ResolvedResource[] };

export interface PluginResourceDependencies {
  /** Pi's static resolution. Missing packages are skipped, never installed. */
  resolve?: (cwd: string, agentDir: string) => Promise<ResolvedResources>;
  /** Home used for `~/.agents/skills`; defaults to the process home. */
  homeDir?: string;
}

const RESOURCE_KEYS = { extension: "extensions", skill: "skills" } as const;
const KINDS: PluginResourceKind[] = ["extension", "skill"];

export async function listPluginResources(
  input: { agentDir: string; folder?: string; loaded?: RuntimeLoadedResources },
  dependencies: PluginResourceDependencies = {},
): Promise<PluginResourceListing> {
  const resolveResources = dependencies.resolve ?? resolvePiResources;
  const home = dependencies.homeDir ?? homedir();
  // The agent directory is never a project, so only user-scope resources come from this pass.
  const user = await resolveResources(input.agentDir, input.agentDir);
  const listing: PluginResourceListing = {
    agentDir: input.agentDir,
    live: input.loaded !== undefined,
    resources: buildResources(user, "user", { agentDir: input.agentDir, home }, input.loaded),
  };
  const folder = validFolder(input.folder);
  if (folder) {
    const project = await resolveResources(folder, input.agentDir);
    listing.folder = { path: folder, resources: buildResources(project, "project", { agentDir: input.agentDir, home }, input.loaded) };
  }
  return listing;
}

/**
 * Turns every entry of one listed resource on or off in the user's Pi settings. A package row
 * covers all of its entries of that kind, the same set `pi config` lists under the package.
 */
export async function setPluginResourceEnabled(
  input: { agentDir: string; kind: PluginResourceKind; id: string; enabled: boolean },
  dependencies: PluginResourceDependencies = {},
): Promise<void> {
  const resolveResources = dependencies.resolve ?? resolvePiResources;
  const { agentDir, kind, id, enabled } = input;
  const entries = matchingEntries(await resolveResources(agentDir, agentDir), kind, id);
  if (entries.length === 0) throw new PluginResourceError("notFound", `No installed ${kind} matches ${id}`);

  const settingsManager = SettingsManager.create(agentDir, agentDir);
  writeLocalOverrides(settingsManager, kind, entries.filter((entry) => entry.metadata.origin === "top-level"), agentDir, enabled);
  writePackageOverrides(settingsManager, kind, entries.filter((entry) => entry.metadata.origin === "package"), enabled);
  await settingsManager.flush();
  const errors = settingsManager.drainErrors();
  if (errors.length > 0) {
    throw new Error(errors.map(({ scope, error }) => `Failed to persist ${scope} settings: ${error.message}`).join("; "));
  }
  const after = matchingEntries(await resolveResources(agentDir, agentDir), kind, id);
  if (after.length === 0 || after.some((entry) => entry.enabled !== enabled)) {
    throw new PluginResourceError("unchanged", `Pi did not ${enabled ? "enable" : "disable"} ${id}`);
  }
}

/**
 * Turns back on the extensions of every user package whose source matches and that has at least one extension
 * Pi does not load. Returns the sources it turned on. A package Pi cannot resolve (not on disk) is left alone.
 */
export async function enablePackageExtensions(
  input: { agentDir: string; matches: (source: string) => boolean },
  dependencies: PluginResourceDependencies = {},
): Promise<string[]> {
  const resolveResources = dependencies.resolve ?? resolvePiResources;
  const resolved = await resolveResources(input.agentDir, input.agentDir);
  const disabled = new Set(resolved.extensions
    .filter((entry) => entry.metadata.scope === "user" && entry.metadata.origin === "package"
      && !entry.enabled && input.matches(entry.metadata.source))
    .map((entry) => entry.metadata.source));
  for (const source of disabled) {
    await setPluginResourceEnabled({ agentDir: input.agentDir, kind: "extension", id: `package:${source}`, enabled: true }, dependencies);
  }
  return [...disabled];
}

/** Folder resources are switched in the top-level `extensions` / `skills` setting. */
function writeLocalOverrides(
  settingsManager: SettingsManager,
  kind: PluginResourceKind,
  entries: ResolvedResource[],
  agentDir: string,
  enabled: boolean,
): void {
  if (entries.length === 0) return;
  let updated = [...(settingsManager.getGlobalSettings()[RESOURCE_KEYS[kind]] ?? [])];
  for (const entry of entries) {
    updated = withOverride(updated, relative(entry.metadata.baseDir ?? agentDir, entry.path), enabled);
  }
  if (kind === "extension") settingsManager.setExtensionPaths(updated);
  else settingsManager.setSkillPaths(updated);
}

/** Package resources are switched in the package entry's filter, which `pi config` also edits. */
function writePackageOverrides(
  settingsManager: SettingsManager,
  kind: PluginResourceKind,
  entries: ResolvedResource[],
  enabled: boolean,
): void {
  if (entries.length === 0) return;
  const key = RESOURCE_KEYS[kind];
  const source = entries[0]!.metadata.source;
  const packages = [...(settingsManager.getGlobalSettings().packages ?? [])];
  const index = packages.findIndex((pkg) => (typeof pkg === "string" ? pkg : pkg.source) === source);
  if (index === -1) throw new PluginResourceError("notFound", `Package ${source} is not in Pi settings`);
  const existing = packages[index]!;
  const pkg: Record<string, unknown> & { source: string } = typeof existing === "string" ? { source: existing } : { ...existing };
  let updated = [...((pkg[key] as string[] | undefined) ?? [])];
  for (const entry of entries) {
    updated = withOverride(updated, relative(entry.metadata.baseDir ?? dirname(entry.path), entry.path), enabled);
  }
  pkg[key] = updated.length > 0 ? updated : undefined;
  // A string entry with no filters left keeps settings.json the way `pi install` wrote it.
  const hasSettings = Object.keys(pkg).some((field) => field !== "source" && pkg[field] !== undefined);
  packages[index] = (hasSettings ? pkg : pkg.source) as (typeof packages)[number];
  settingsManager.setPackages(packages);
}

/** Same rule as `pi config`: drop earlier overrides for the path, then append the new one. */
function withOverride(entries: string[], pattern: string, enabled: boolean): string[] {
  // Settings hold `/` on every system.
  pattern = toForwardSlashes(pattern);
  // Plain entries are paths Pi loads; only `+`, `-`, and `!` entries are overrides of this path.
  const kept = entries.filter((entry) => !(/^[!+-]/.test(entry) && entry.slice(1) === pattern));
  return [...kept, `${enabled ? "+" : "-"}${pattern}`];
}

function matchingEntries(resolved: ResolvedResources, kind: PluginResourceKind, id: string): ResolvedResource[] {
  const entries = resolved[RESOURCE_KEYS[kind]].filter((entry) => entry.metadata.scope === "user" && entry.metadata.source !== "builtin");
  if (id.startsWith("package:")) {
    const source = id.slice("package:".length);
    return entries.filter((entry) => entry.metadata.origin === "package" && entry.metadata.source === source);
  }
  if (id.startsWith("local:")) {
    const path = resolve(id.slice("local:".length));
    return entries.filter((entry) => entry.metadata.origin === "top-level" && resolve(entry.path) === path);
  }
  return [];
}

async function resolvePiResources(cwd: string, agentDir: string): Promise<ResolvedResources> {
  const settingsManager = SettingsManager.create(cwd, agentDir);
  const resolved = await new DefaultPackageManager({ cwd, agentDir, settingsManager }).resolve(async () => "skip");
  return { extensions: resolved.extensions, skills: resolved.skills };
}

function validFolder(folder: string | undefined): string | undefined {
  if (!folder || !isAbsolute(folder)) return undefined;
  try {
    return statSync(folder).isDirectory() ? resolve(folder) : undefined;
  } catch {
    return undefined;
  }
}

interface ListContext {
  agentDir: string;
  home: string;
}

function buildResources(
  resolved: ResolvedResources,
  scope: "user" | "project",
  context: ListContext,
  loaded: RuntimeLoadedResources | undefined,
): PluginResource[] {
  const resources: PluginResource[] = [];
  for (const kind of KINDS) {
    const entries = resolved[RESOURCE_KEYS[kind]].filter((entry) => entry.metadata.scope === scope && entry.metadata.source !== "builtin");
    const packages = new Map<string, ResolvedResource[]>();
    for (const entry of entries) {
      if (entry.metadata.origin === "package") {
        packages.set(entry.metadata.source, [...(packages.get(entry.metadata.source) ?? []), entry]);
      } else {
        resources.push(localResource(kind, entry, scope, context, loaded));
      }
    }
    for (const [source, packageEntries] of packages) {
      resources.push(packageResource(kind, source, packageEntries, scope, loaded));
    }
  }
  return resources.sort((left, right) => left.kind.localeCompare(right.kind) || left.name.localeCompare(right.name));
}

function packageResource(
  kind: PluginResourceKind,
  source: string,
  entries: ResolvedResource[],
  scope: "user" | "project",
  loaded: RuntimeLoadedResources | undefined,
): PluginResource {
  const first = entries[0]!;
  const root = first.metadata.packageRoot ?? first.metadata.baseDir ?? dirname(first.path);
  const manifest = readManifest(root);
  const skills = kind === "skill" ? entries.map((entry) => readSkill(entry.path)) : [];
  const single = skills.length === 1 ? skills[0] : undefined;
  return {
    id: `package:${source}`,
    kind,
    origin: "package",
    scope,
    source,
    name: single?.name ?? manifest.name ?? sourceName(source),
    ...(manifest.name ? { packageName: manifest.name } : {}),
    ...(manifest.version ? { version: manifest.version } : {}),
    ...optionalDescription(single?.description ?? manifest.description),
    path: root,
    enabled: entries.some((entry) => entry.enabled),
    skills: skills.map((skill) => skill.name),
    ...liveDetails(kind, entries, loaded),
    removal: scope === "user" ? "package" : "none",
  };
}

function localResource(
  kind: PluginResourceKind,
  entry: ResolvedResource,
  scope: "user" | "project",
  context: ListContext,
  loaded: RuntimeLoadedResources | undefined,
): PluginResource {
  const target = localTarget(kind, entry.path);
  const skill = kind === "skill" ? readSkill(entry.path) : undefined;
  const manifest: { description?: string } = kind === "extension" && target !== entry.path ? readManifest(target) : {};
  const trashable = scope === "user" && entry.metadata.source === "auto" && removableRoots(kind, context).has(dirname(target));
  return {
    id: `local:${resolve(entry.path)}`,
    kind,
    origin: "local",
    scope,
    source: entry.metadata.source,
    name: skill?.name ?? (target === entry.path ? basename(target, extname(target)) : basename(target)),
    ...optionalDescription(skill?.description ?? manifest.description),
    path: target,
    baseDir: resourceRoot(kind, target),
    enabled: entry.enabled,
    skills: skill ? [skill.name] : [],
    ...liveDetails(kind, [entry], loaded),
    removal: trashable ? "trash" : "none",
    ...(trashable ? { trashPath: target } : {}),
  };
}

/** An extension folder holds an `index.*` entry; a skill folder holds `SKILL.md`. */
function localTarget(kind: PluginResourceKind, path: string): string {
  const file = basename(path);
  if (kind === "skill") return file === "SKILL.md" ? dirname(path) : path;
  return /^index\.[cm]?[jt]s$/.test(file) ? dirname(path) : path;
}

/** The nearest `extensions` or `skills` folder above a resource, or its parent. */
function resourceRoot(kind: PluginResourceKind, target: string): string {
  const rootName = RESOURCE_KEYS[kind];
  let directory = dirname(target);
  for (let depth = 0; depth < 6; depth += 1) {
    if (basename(directory) === rootName) return directory;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return dirname(target);
}

/** Only auto-discovered entries directly under these folders can move to the Trash without leaving a dangling setting. */
function removableRoots(kind: PluginResourceKind, context: ListContext): Set<string> {
  const roots = kind === "skill"
    ? [join(context.agentDir, "skills"), join(context.home, ".agents", "skills")]
    : [join(context.agentDir, "extensions")];
  return new Set(roots.map((root) => resolve(root)));
}

function liveDetails(
  kind: PluginResourceKind,
  entries: ResolvedResource[],
  loaded: RuntimeLoadedResources | undefined,
): Pick<PluginResource, "tools" | "commands" | "events" | "loadError" | "shadowedBy"> {
  const details: Pick<PluginResource, "tools" | "commands" | "events" | "loadError" | "shadowedBy"> = { tools: [], commands: [], events: [] };
  if (!loaded) return details;
  const keys = new Set(entries.flatMap((entry) => pathKeys(entry.path)));
  const matches = (...paths: string[]) => paths.some((path) => pathKeys(path).some((key) => keys.has(key)));
  if (kind === "extension") {
    const tools = new Set<string>();
    const commands = new Set<string>();
    const events = new Set<string>();
    for (const extension of loaded.extensions) {
      if (!matches(extension.path, extension.resolvedPath)) continue;
      extension.tools.forEach((name) => tools.add(name));
      extension.commands.forEach((name) => commands.add(name));
      extension.events.forEach((name) => events.add(name));
    }
    details.tools = [...tools].sort();
    details.commands = [...commands].sort();
    details.events = [...events].sort();
    const failure = loaded.extensionErrors.find((error) => matches(error.path));
    if (failure) details.loadError = failure.error;
  } else {
    const collision = loaded.skillCollisions.find((candidate) => matches(candidate.loserPath));
    if (collision) details.shadowedBy = { name: collision.name, path: collision.winnerPath };
  }
  return details;
}

function pathKeys(path: string): string[] {
  const resolved = resolve(path);
  try {
    const real = realpathSync(resolved);
    return real === resolved ? [resolved] : [resolved, real];
  } catch {
    return [resolved];
  }
}

function readManifest(directory: string): { name?: string; version?: string; description?: string } {
  const path = join(directory, "package.json");
  if (!existsSync(path)) return {};
  try {
    const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    return {
      ...(typeof manifest.name === "string" && manifest.name ? { name: manifest.name } : {}),
      ...(typeof manifest.version === "string" && manifest.version ? { version: manifest.version } : {}),
      ...(typeof manifest.description === "string" && manifest.description.trim() ? { description: manifest.description.trim() } : {}),
    };
  } catch {
    return {};
  }
}

function readSkill(path: string): { name: string; description?: string } {
  const file = extname(path) === ".md" ? path : join(path, "SKILL.md");
  const fallback = basename(file) === "SKILL.md" ? basename(dirname(file)) : basename(file, ".md");
  try {
    const { frontmatter } = parseFrontmatter(readFileSync(file, "utf8"));
    const name = typeof frontmatter.name === "string" && frontmatter.name.trim() ? frontmatter.name.trim() : fallback;
    const description = typeof frontmatter.description === "string" && frontmatter.description.trim() ? frontmatter.description.trim() : undefined;
    return { name, ...(description ? { description } : {}) };
  } catch {
    return { name: fallback };
  }
}

function optionalDescription(description: string | undefined): { description?: string } {
  return description ? { description } : {};
}

/** `npm:@scope/name@1.0.0` -> `@scope/name`; git and local sources keep their last path segment. */
function sourceName(source: string): string {
  if (source.startsWith("npm:")) {
    const spec = source.slice(4);
    const at = spec.indexOf("@", spec.startsWith("@") ? 1 : 0);
    return at > 0 ? spec.slice(0, at) : spec;
  }
  const trimmed = source.replace(/[#@][^/]*$/, "").replace(/\/+$/, "");
  return basename(trimmed).replace(/\.git$/, "") || source;
}

/** What a live session's resource loader actually loaded: extensions with their registrations,
 * load errors, and skill name collisions. Feeds the Hub's installed plugin list. */
export function describeSessionLoadedResources(session: AgentSession): RuntimeLoadedResources {
  const loader = session.resourceLoader;
  const loaded = loader.getExtensions();
  return {
    extensions: loaded.extensions.map((extension) => ({
      path: extension.path,
      resolvedPath: extension.resolvedPath,
      tools: [...extension.tools.keys()],
      commands: [...extension.commands.keys()],
      events: [...extension.handlers.keys()],
    })),
    extensionErrors: loaded.errors.map(({ path, error }) => ({ path, error })),
    skillCollisions: loader.getSkills().diagnostics.flatMap((diagnostic) => {
      const collision = diagnostic.type === "collision" ? diagnostic.collision : undefined;
      return collision?.resourceType === "skill"
        ? [{ name: collision.name, winnerPath: collision.winnerPath, loserPath: collision.loserPath }]
        : [];
    }),
  };
}
