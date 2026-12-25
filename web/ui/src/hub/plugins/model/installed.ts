/** The installed half of a tab (`PickyHubInstalledPresentation`): everything Pi loads, by where it came from. */
import type { SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { DOT, abbreviated, counted, isInside, lastComponent, naturalOrder, normalizedQuery, parentOf } from "../shared/text";
import type { ResourceKind } from "./catalog";
import type { PluginItem } from "./item";
import type { SubagentsState } from "./subagents";
import type { PluginResource } from "./types";

export type RowOrigin =
  /** A plugin of the catalog: update, removal and setup are the catalog's. */
  | { kind: "catalog"; item: PluginItem }
  | { kind: "package" }
  /** A folder or a file in the user's own folders. */
  | { kind: "local" }
  /** Only one project folder loads it. */
  | { kind: "folder" }
  /** One row for the whole subagent feature. */
  | { kind: "subagents"; isOn: boolean }
  /** Comes with subagents: it can be off, not removed. */
  | { kind: "subagentSkill" };

export interface InstalledRow {
  id: string;
  origin: RowOrigin;
  /** Absent for a catalog plugin the daemon has not listed. */
  resource?: PluginResource;
  title: string;
  summary?: string;
  icon: SymbolName;
  version?: string;
}

export type GroupKind = "catalog" | "packages" | "subagentSkills" | "folder";
export interface InstalledGroup {
  id: string;
  kind: GroupKind;
  path?: string;
  rows: InstalledRow[];
}

export const itemOf = ({ origin }: InstalledRow): PluginItem | undefined => (origin.kind === "catalog" ? origin.item : undefined);
/** Picky needs it: no switch, no removal, and the row says why. */
export const isRequired = (row: InstalledRow): boolean => itemOf(row)?.plugin.isRequired === true;
export const isRowOn = ({ origin, resource }: InstalledRow): boolean => (origin.kind === "subagents" ? origin.isOn : (resource?.enabled ?? true));
export const canToggle = (row: InstalledRow): boolean => row.origin.kind === "subagents" || (row.resource?.scope === "user" && !isRequired(row));

/** `@scope/pi-extension-open-pr` reads `open-pr`; a package with one skill goes by the skill's name. */
export function displayName({ origin, kind, skills, name, packageName }: PluginResource): string {
  if (origin !== "package" || (kind === "skill" && skills.length === 1)) return name;
  return (packageName ?? name).replace(/^@[^/]*\//, "").replace(/^pi-(?:extension|skill)-(?=.)/, "");
}

const MOST_NAMES = 3;
const some = (names: readonly string[]): string => names.slice(0, MOST_NAMES).join(", ") + (names.length > MOST_NAMES ? " \u2026" : "");
/** Its description, else what the running session saw it register. */
export function resourceSummary({ description, commands, tools, events }: PluginResource): string | undefined {
  if (description) return description;
  if (commands.length > 0) return t("hub.plugins.installed.provides.commands", some(commands.map((name) => `/${name}`)));
  if (tools.length > 0) return t("hub.plugins.installed.provides.tools", some(tools));
  return events.length > 0 ? t("hub.plugins.installed.provides.events", some(events)) : undefined;
}

export const matchesItem = (resource: PluginResource, { bundled, id, installedSource }: PluginItem): boolean =>
  (bundled ? resource.origin === "local" && lastComponent(resource.path) === id : resource.origin === "package" && resource.source === installedSource);
/** By the folder's name, whoever put it there. */
export const isSubagentSkill = ({ kind, scope, origin, path }: PluginResource, subagentSkills: readonly string[]): boolean => kind === "skill" && scope === "user" && origin === "local" && subagentSkills.includes(lastComponent(path));

export function resourceRow(resource: PluginResource, kind: "package" | "local" | "folder" | "subagentSkill"): InstalledRow {
  return { id: resource.id, origin: { kind }, resource, title: displayName(resource), summary: resourceSummary(resource), icon: resource.kind === "skill" ? "book.closed" : "puzzlepiece.extension", version: resource.version };
}
export const originOf = (resource: PluginResource, subagentSkills: readonly string[]): "package" | "local" | "folder" | "subagentSkill" =>
  (resource.scope !== "user" ? "folder" : resource.origin === "package" ? "package" : isSubagentSkill(resource, subagentSkills) ? "subagentSkill" : "local");

export const subagentsSummary = (roles: number, skills: number): string => [
  counted("hub.subagents.row.roles.one", "hub.subagents.row.roles.other", roles), counted("hub.subagents.row.skills.one", "hub.subagents.row.skills.other", skills), t("hub.subagents.row.picklesOnly"),
].join(DOT);

const folderOf = ({ baseDir, path }: PluginResource): string => baseDir ?? parentOf(path);

function shown(rows: readonly InstalledRow[], needle: string): InstalledRow[] {
  const haystack = ({ title, summary, resource, origin }: InstalledRow): string => [
    title, summary, ...(resource ? [resource.name, resource.packageName, resource.path, ...resource.commands, ...resource.tools, ...resource.skills] : []), ...(origin.kind === "catalog" ? [origin.item.id, origin.item.plugin.command] : []),
  ].filter(Boolean).join(" ").toLowerCase();
  return rows.filter((row) => needle === "" || haystack(row).includes(needle)).sort((one, other) => naturalOrder(one.title, other.title));
}

export interface InstalledInput {
  kind: ResourceKind;
  resources: readonly PluginResource[];
  items: readonly PluginItem[];
  agentDir?: string;
  query: string;
  subagents?: SubagentsState;
  /** The skills that come with subagents. */
  subagentSkills: readonly string[];
}

export function installedGroups({ kind, resources, items, agentDir, query, subagents, subagentSkills }: InstalledInput): InstalledGroup[] {
  const ofKind = items.filter((item) => item.kind === kind && item.externalResource === undefined);
  const own = resources.filter((resource) => resource.kind === kind && resource.scope === "user");
  const claimed = new Set<string>();
  const catalog = ofKind.filter(({ isInstalled }) => isInstalled).map((item): InstalledRow => {
    const resource = own.find((candidate) => matchesItem(candidate, item));
    if (resource) claimed.add(resource.id);
    return { id: item.id, origin: { kind: "catalog", item }, resource, title: item.title, summary: item.summary, icon: item.plugin.icon, version: item.version ?? resource?.version };
  });
  if (kind === "extension" && subagents) catalog.push({ id: "subagents", origin: { kind: "subagents", isOn: subagents.enabled }, title: t("hub.subagents.row.title"), summary: subagentsSummary(subagents.roles.length, subagentSkills.length), icon: "person.2.wave.2" });
  // Picky's own folders belong to their catalog entry also while it reads "not installed", such as a developer's link.
  const bundled = new Set(ofKind.filter((item) => item.bundled).map(({ id }) => id));
  const free = own.filter(({ id }) => !claimed.has(id));
  const local = free.filter((resource) => originOf(resource, subagentSkills) === "local" && !bundled.has(lastComponent(resource.path)));
  const folders = [...new Set(local.map(folderOf))];
  const isAgents = (path: string): boolean => agentDir !== undefined && isInside(path, agentDir);
  folders.sort((one, other) => Number(isAgents(other)) - Number(isAgents(one)) || (one < other ? -1 : 1));
  const needle = normalizedQuery(query);
  const rows = (origin: "package" | "subagentSkill"): InstalledRow[] => free.filter((resource) => originOf(resource, subagentSkills) === origin).map((resource) => resourceRow(resource, origin));
  return [
    { id: "catalog", kind: "catalog" as const, rows: catalog },
    { id: "packages", kind: "packages" as const, rows: rows("package") },
    { id: "subagent-skills", kind: "subagentSkills" as const, rows: rows("subagentSkill") },
    ...folders.map((path) => ({ id: `folder:${path}`, kind: "folder" as const, path, rows: local.filter((resource) => folderOf(resource) === path).map((resource) => resourceRow(resource, "local")) })),
  ].map((group) => ({ ...group, rows: shown(group.rows, needle) })).filter((group) => group.rows.length > 0);
}

/** What one project folder adds, by the path inside it. Read-only. */
export function folderGroups(kind: ResourceKind, folder: { path: string; resources: readonly PluginResource[] } | undefined, query: string, home?: string): InstalledGroup[] {
  if (!folder) return [];
  const rows = shown(folder.resources.filter((resource) => resource.kind === kind).map((resource) => resourceRow(resource, "folder")), normalizedQuery(query));
  const paths = [...new Set(rows.map(({ resource }) => folderOf(resource!)))].sort();
  return paths.map((path) => ({ id: path, kind: "folder", path: isInside(path, folder.path) ? path.slice(folder.path.replace(/[\\/]+$/, "").length + 1) : abbreviated(path, home), rows: rows.filter(({ resource }) => folderOf(resource!) === path) }));
}

/** What Pi tries to load and cannot: extensions that fail, skills another one of the same name hides. */
export function problemCount(kind: ResourceKind, resources: readonly PluginResource[]): number {
  return resources.filter((resource) => resource.kind === kind && resource.scope === "user" && resource.enabled && (kind === "extension" ? resource.loadError : resource.shadowedBy) !== undefined).length;
}
export function firstProblem(groups: readonly InstalledGroup[]): { group: string; row: string } | undefined {
  for (const group of groups) {
    const row = group.rows.find(({ resource }) => resource?.enabled && (resource.loadError !== undefined || resource.shadowedBy !== undefined));
    if (row) return { group: group.id, row: row.id };
  }
  return undefined;
}
