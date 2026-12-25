/** The page's state, and the plugins that follow from it (`PickyHubPluginCatalogViewModel.items`). */
import { t } from "../../../i18n";
import type { CatalogPlugin, CategoryId, PluginHost, PluginState, ResourceKind } from "./catalog";
import { displayName } from "./installed";
import type { PluginItem } from "./item";
import type { PluginResource, ResourceListing } from "./types";
import type { Bulk } from "./updates";

export interface Feedback {
  text: string;
  isError: boolean;
  /** Whose action it was. */
  plugin?: string;
}

export interface PluginsState {
  host: PluginHost;
  mainAgentName: string;
  isCheckingUpdates: boolean;
  hasCheckedUpdates: boolean;
  listing: ResourceListing;
  isListing: boolean;
  hasListed: boolean;
  listError?: string;
  folders: readonly string[];
  folder?: string;
  /** Changes on their way, by plugin or resource id; the text is the progress to show, if any. */
  pending: Readonly<Record<string, { progress?: string }>>;
  /** Packages another plugin's install is taking away, as Pi's settings have them. */
  leaving: readonly string[];
  busyResources: readonly string[];
  errors: Readonly<Record<string, string>>;
  successes: Readonly<Record<string, string>>;
  resourceErrors: Readonly<Record<string, string>>;
  updated: readonly string[];
  bulk?: Bulk;
  feedback?: Feedback;
  kind: ResourceKind;
  category?: CategoryId;
  query: string;
  collapsed: ReadonlySet<string>;
}

/** What is the same for every kind of plugin. */
const activity = (state: PluginsState, id: string): Pick<PluginItem, "error" | "success" | "progress"> => ({ error: state.errors[id], success: state.successes[id], progress: state.pending[id]?.progress });

/** `npm:@scope/name@1.2.3` reads `@scope/name`. */
const plainName = (source: string): string => source.replace(/^npm:/, "").replace(/(?<=.)@[^@/]*$/, "");

function catalogItem(state: PluginsState, plugin: CatalogPlugin, own: PluginState): PluginItem {
  const { catalog, states, updates, conflicts } = state.host;
  const { id, source } = plugin;
  const { installedSource, version, bundled, replacedSources: [replaced] } = own;
  const replacedId = states!.plugins.find((other) => other.installedSource !== undefined && other.installedSource === replaced)?.id;
  const place = states!.dashboard.indexOf(id);
  const replacedPlugin = catalog!.plugins.find((other) => other.id === replacedId);
  return {
    ...own, id, plugin, category: catalog!.categories.find((category) => category.id === plugin.category), kind: plugin.kind, title: t(plugin.title), summary: plugin.namesAgent ? t(plugin.description, state.mainAgentName) : t(plugin.description),
    version, installedSource, latestVersion: own.hasUpdate ? updates?.latestVersions[source] : undefined, bundled, modifiedSkill: bundled?.modifiedSkill, conflicts: conflicts.filter((conflict) => conflict.source === source),
    isBusy: id in state.pending || (installedSource !== undefined && state.leaving.includes(installedSource)), ...(replaced === undefined ? {} : { replacedTitle: replacedPlugin ? t(replacedPlugin.title) : plainName(replaced) }), ...(place < 0 ? {} : { dashboardPlace: place }), ...activity(state, id),
  };
}

/** A package outside the catalog that is outdated, was just updated, or is being changed shares the update list. */
export function externalItem(state: PluginsState, resource: PluginResource): PluginItem {
  const { updates } = state.host;
  const hasUpdate = updates?.sources.includes(resource.source) === true;
  const isSkill = resource.kind === "skill";
  const plugin: CatalogPlugin = { id: resource.id, source: resource.source, command: "", category: "development", icon: isSkill ? "book.closed" : "puzzlepiece.extension", title: resource.name, description: resource.description ?? "", useCases: [], provider: resource.packageName ?? resource.source, kind: resource.kind };
  return {
    id: resource.id, plugin, kind: resource.kind, title: displayName(resource), summary: resource.description ?? "", isInstalled: true, version: resource.version, hasUpdate, latestVersion: hasUpdate ? updates?.latestVersions[resource.source] : undefined,
    isBusy: resource.id in state.pending || state.busyResources.includes(resource.id), conflicts: [], externalResource: resource.id, installedSource: resource.source,
    canInstall: false, canRemove: true, allowsBulkUpdate: hasUpdate, canRemoveDuplicates: false, isVisible: false, replacedSources: [], blockingOwners: [], ...activity(state, resource.id),
  };
}

/** Everything the page can show or do something with, in the Host's order: what ships with Picky first. */
export function pluginItems(state: PluginsState): PluginItem[] {
  const { catalog, states, updates } = state.host;
  if (!catalog || !states) return [];
  const listed = states.plugins.flatMap((own) => { const plugin = catalog.plugins.find(({ id }) => id === own.id); return plugin ? [catalogItem(state, plugin as CatalogPlugin, own)] : []; });
  const known = new Set(states.plugins.map(({ installedSource }) => installedSource));
  const external = state.listing.resources.filter(({ id, origin, scope, source }) => origin === "package" && scope === "user" && !known.has(source) && (updates?.sources.includes(source) || state.updated.includes(id) || id in state.pending || id in state.errors));
  return [...listed, ...external.map((resource) => externalItem(state, resource))];
}
