/** The page's state, and the plugins that follow from it (`PickyHubPluginCatalogViewModel.items`). */
import { currentLocale, t } from "../../../i18n";
import { BUNDLED, BUNDLED_ORDER, bundledPlugin, type CatalogPlugin, type Category, type ResourceKind } from "./catalog";
import { displayName } from "./installed";
import { unofferedEditions, type PluginItem } from "./item";
import { RECOMMENDATIONS } from "./recommendation";
import { installedPackage, packageIdentity, type PackageFiles } from "./source";
import type { BundledRow, PackageConflict, PackageUpdates, PluginResource, ResourceListing } from "./types";
import type { Bulk } from "./updates";

export interface Feedback {
  text: string;
  isError: boolean;
  /** Whose action it was. */
  plugin?: string;
}

export interface PluginsState {
  catalog: readonly CatalogPlugin[];
  mainAgentName: string;
  files: PackageFiles;
  bundled: readonly BundledRow[];
  updates: PackageUpdates;
  isCheckingUpdates: boolean;
  hasCheckedUpdates: boolean;
  /** By package source. */
  conflicts: Readonly<Record<string, readonly PackageConflict[]>>;
  listing: ResourceListing;
  isListing: boolean;
  hasListed: boolean;
  listError?: string;
  folders: readonly string[];
  folder?: string;
  /** Changes on their way, by plugin or resource id; the text is the progress to show, if any. */
  pending: Readonly<Record<string, { progress?: string }>>;
  /** Packages another plugin's install is taking away. */
  leaving: readonly string[];
  busyResources: readonly string[];
  errors: Readonly<Record<string, string>>;
  successes: Readonly<Record<string, string>>;
  resourceErrors: Readonly<Record<string, string>>;
  updated: readonly string[];
  bulk?: Bulk;
  feedback?: Feedback;
  kept: ReadonlySet<string>;
  kind: ResourceKind;
  category?: Category;
  query: string;
  collapsed: ReadonlySet<string>;
}

const retired = new Set(RECOMMENDATIONS.map(({ plugin }) => plugin));

/** What is the same for every kind of plugin. */
const activity = (state: PluginsState, id: string): Pick<PluginItem, "error" | "success" | "progress"> => ({ error: state.errors[id], success: state.successes[id], progress: state.pending[id]?.progress });

function curatedItem(state: PluginsState, plugin: CatalogPlugin): PluginItem {
  const { id, source } = plugin;
  const installed = installedPackage(source, state.files);
  const hasUpdate = installed !== undefined && !installed.isPinned && state.updates.sources.includes(source);
  return {
    id, plugin, kind: plugin.kind ?? (source.includes("/pi-skill-") ? "skill" : "extension"), title: t(plugin.title), summary: t(plugin.description),
    isInstalled: installed !== undefined, version: installed?.version, hasUpdate, latestVersion: hasUpdate ? state.updates.latestVersions[source] : undefined,
    isBusy: id in state.pending || state.leaving.includes(packageIdentity(source)), conflicts: state.conflicts[source] ?? [], isRetired: retired.has(id), ...activity(state, id),
  };
}

function bundledItem(state: PluginsState, { name, kind, status, modifiedSkill }: BundledRow): PluginItem {
  const plugin = bundledPlugin(name, kind);
  return {
    id: name, plugin, kind: plugin.kind!, title: t(plugin.title), summary: BUNDLED[name]!.namesAgent ? t(plugin.description, state.mainAgentName) : t(plugin.description),
    isInstalled: status.state === "installed" || status.state === "outdated", hasUpdate: status.state === "outdated", isBusy: name in state.pending, bundled: status, modifiedSkill, conflicts: [], isRetired: false, ...activity(state, name),
  };
}

/** A package outside the catalog that is outdated, was just updated, or is being changed shares the update list. */
export function externalItem(state: PluginsState, resource: PluginResource): PluginItem {
  const hasUpdate = state.updates.sources.includes(resource.source);
  const isSkill = resource.kind === "skill";
  const plugin: CatalogPlugin = { id: resource.id, source: resource.source, command: "", category: "development", icon: isSkill ? "book.closed" : "puzzlepiece.extension", title: resource.name, description: resource.description ?? "", useCases: [], provider: resource.packageName ?? resource.source, kind: resource.kind };
  return {
    id: resource.id, plugin, kind: resource.kind, title: displayName(resource), summary: resource.description ?? "", isInstalled: true, version: resource.version, hasUpdate, latestVersion: hasUpdate ? state.updates.latestVersions[resource.source] : undefined,
    isBusy: resource.id in state.pending || state.busyResources.includes(resource.id), conflicts: [], isRetired: false, externalResource: resource.id, ...activity(state, resource.id),
  };
}

/** Everything the page can show or do something with. Bundled ones come first. */
export function pluginItems(state: PluginsState): PluginItem[] {
  const bundled = state.bundled.filter(({ name, status }) => status.state !== "bundleMissing" && name in BUNDLED).sort((one, other) => BUNDLED_ORDER.indexOf(one.name) - BUNDLED_ORDER.indexOf(other.name));
  const listed = [...bundled.map((row) => bundledItem(state, row)), ...state.catalog.map((plugin) => curatedItem(state, plugin))];
  const unoffered = unofferedEditions(listed, currentLocale());
  const known = new Set(state.catalog.map(({ source }) => packageIdentity(source)));
  const external = state.listing.resources.filter(({ id, origin, scope, source }) => origin === "package" && scope === "user" && !known.has(packageIdentity(source)) && (state.updates.sources.includes(source) || state.updated.includes(id) || id in state.pending || id in state.errors));
  return [...listed.map((item) => (unoffered.has(item.id) ? { ...item, isUnofferedEdition: true } : item)), ...external.map((resource) => externalItem(state, resource))];
}
