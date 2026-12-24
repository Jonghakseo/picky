/**
 * What may be done with each plugin (`PickyHubPluginItem`, `PickyPluginLanguageEditions`, `PickyHubPluginRecommendation` and `recommended`
 * of `PickyHubPluginCatalogViewModel`). Nothing of Node here, so a page may load this file instead of asking for every change of `activity`.
 */
import type { BundledPluginState, CatalogPlugin, PackageConflict, PluginActivity, PluginAdvice, PluginCatalog, PluginState, PluginStates } from "../plugin-catalog-protocol.js";
import { packageIdentity } from "./package-source.js";

export interface InstalledPackage {
  /** As Pi's settings write it. */
  source: string;
  isPinned: boolean;
  version?: string;
}

export interface DecisionInput {
  /** By plugin id. */
  packages: Readonly<Record<string, InstalledPackage>>;
  bundled: readonly BundledPluginState[];
  language: string;
  updates?: readonly string[];
  conflicts?: readonly PackageConflict[];
  activity?: PluginActivity;
  kept?: readonly string[];
}

/** Offered when no edition is written in the app's language. */
const FALLBACK_LANGUAGE = "en";

export function decidePlugins(catalog: PluginCatalog, input: DecisionInput): PluginStates {
  const [busy, failed, succeeded] = [new Set(input.activity?.busy), new Set(input.activity?.failed), new Set(input.activity?.succeeded)];
  const bundled = new Map(input.bundled.map((row) => [row.name, row]));
  const listed = catalog.plugins.filter((plugin) => plugin.bundled === undefined || (bundled.get(plugin.id)?.state ?? "bundleMissing") !== "bundleMissing");
  const isInstalled = ({ id }: CatalogPlugin): boolean => {
    const row = bundled.get(id);
    return row ? row.state === "installed" || row.state === "outdated" : input.packages[id] !== undefined;
  };
  /** The user has it, or a card has something to say about it. */
  const isHeld = (plugin: CatalogPlugin): boolean => isInstalled(plugin) || busy.has(plugin.id) || failed.has(plugin.id);
  const unoffered = unofferedEditions(listed, input.language, isHeld);
  const retired = new Set(catalog.recommendations.map(({ plugin }) => plugin));

  const plugins = listed.map((plugin): PluginState => {
    const { id, source } = plugin;
    const [row, installed, isUnofferedEdition] = [bundled.get(id), isInstalled(plugin), unoffered.has(id)];
    const conflicts = row ? [] : (input.conflicts ?? []).filter((conflict) => conflict.source === source);
    const replaced = installed ? [] : replacedBy(plugin, conflicts);
    const blocking = conflicts.filter((conflict) => !replaced.includes(conflict));
    const hasUpdate = row ? row.state === "outdated" : isOutdated(input.packages[id], source, input.updates);
    const isFree = row ? row.state === "notInstalled" || row.state === "legacySymlink" : !installed && blocking.length === 0;
    return {
      id, isInstalled: installed, ...packageFields(input.packages[id]), ...(row ? { bundled: row } : {}),
      isUnofferedEdition,
      isVisible: !plugin.isRequired && !isUnofferedEdition && (!retired.has(id) || isHeld(plugin)),
      canInstall: !retired.has(id) && !isUnofferedEdition && isFree,
      canRemove: !plugin.isRequired && installed,
      hasUpdate,
      allowsBulkUpdate: hasUpdate && !row?.modifiedSkill,
      canRemoveDuplicates: blocking.some(({ removal }) => removal !== undefined && removal.kind !== "manual"),
      replacedSources: [...new Set(replaced.flatMap(({ removal }) => (removal?.kind === "package" ? [removal.source] : [])))].sort(),
      blockingOwners: [...new Set(blocking.map(({ ownerPath }) => ownerPath))].sort(),
    };
  });

  const states = new Map(plugins.map((state) => [state.id, state]));
  const pool = catalog.dashboard.pool.flatMap((id) => (retired.has(id) ? [] : (states.get(id) ?? [])));
  // What can still be installed comes first, and a card that was just used keeps its place.
  const isActive = (state: PluginState): boolean => !state.isInstalled || busy.has(state.id) || failed.has(state.id) || succeeded.has(state.id);
  const dashboard = [...pool.filter(isActive), ...pool.filter((state) => !isActive(state))].slice(0, catalog.dashboard.limit).map(({ id }) => id);

  const kept = new Set(input.kept);
  const advice = catalog.recommendations.flatMap(({ id, plugin, replacement: replacementId }): PluginAdvice[] => {
    const [current, replacement] = [states.get(plugin), replacementId === undefined ? undefined : states.get(replacementId)];
    if (!current || !(current.isInstalled || busy.has(plugin) || failed.has(plugin)) || (replacementId !== undefined && !replacement)) return [];
    const isBusy = busy.has(plugin) || (replacementId !== undefined && busy.has(replacementId));
    // The old plugin goes only once its replacement is there and healthy.
    const isReady = !replacement || (replacement.isInstalled && !failed.has(replacement.id) && replacement.blockingOwners.length === 0);
    return [{ id, isKept: kept.has(id), canInstallReplacement: replacement !== undefined && current.isInstalled && !isBusy && replacement.canInstall, canRemoveCurrent: current.canRemove && !isBusy && isReady }];
  });
  return { plugins, dashboard, advice };
}

function packageFields(own: InstalledPackage | undefined): Pick<PluginState, "installedSource" | "isPinned" | "version"> {
  return own ? { installedSource: own.source, isPinned: own.isPinned, ...(own.version === undefined ? {} : { version: own.version }) } : { isPinned: false };
}
const isOutdated = (own: InstalledPackage | undefined, source: string, updates: readonly string[] = []): boolean => own !== undefined && !own.isPinned && updates.includes(source);

/** Copies that come from a package this plugin takes over from: an install removes them. Once both are installed they are plain duplicates. */
function replacedBy(plugin: CatalogPlugin, conflicts: readonly PackageConflict[]): PackageConflict[] {
  const replaces = new Set(plugin.replaces?.map(packageIdentity));
  return conflicts.filter(({ removal }) => removal?.kind === "package" && replaces.has(packageIdentity(removal.source)));
}

/**
 * The editions the catalog does not offer. Someone who has one keeps seeing that one only, so a change of language does not bring the
 * plugin back as something to install. Else the app's language decides, then English, then the first one.
 */
function unofferedEditions(plugins: readonly CatalogPlugin[], language: string, isHeld: (plugin: CatalogPlugin) => boolean): ReadonlySet<string> {
  const hidden = new Set<string>();
  for (const family of new Set(plugins.flatMap(({ edition }) => (edition ? [edition.family] : [])))) {
    const editions = plugins.filter(({ edition }) => edition?.family === family);
    const written = (code: string): CatalogPlugin | undefined => editions.find(({ edition }) => edition?.language === code);
    const held = editions.filter(isHeld);
    const offered = held.length > 0 ? held : [written(language) ?? written(FALLBACK_LANGUAGE) ?? editions[0]];
    for (const edition of editions) if (!offered.includes(edition)) hidden.add(edition.id);
  }
  return hidden;
}
