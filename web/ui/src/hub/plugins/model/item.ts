/** One plugin as the page draws it, and what may be done with it (`PickyHubPluginItem`). */
import { hubTokens } from "../../../desktop/tokens/hub";
import { t } from "../../../i18n";
import type { StatusTone } from "../../components/states";
import { DOT, normalizedQuery } from "../shared/text";
import { CATEGORIES, CATEGORY_KEY, CURATED, providerOf, RECOMMENDED_POOL, resourceKind, type CatalogPlugin, type Category, type ResourceKind } from "./catalog";
import { packageIdentity } from "./source";
import type { BundledStatus, PackageConflict, SkillRevision } from "./types";

export interface PluginItem {
  id: string;
  plugin: CatalogPlugin;
  kind: ResourceKind;
  title: string;
  summary: string;
  isInstalled: boolean;
  version?: string;
  error?: string;
  success?: string;
  progress?: string;
  hasUpdate: boolean;
  latestVersion?: string;
  isBusy: boolean;
  /** Set for what ships with Picky. */
  bundled?: BundledStatus;
  modifiedSkill?: SkillRevision;
  /** Other installed copies of its tools or skills. */
  conflicts: readonly PackageConflict[];
  /** A `Recommendation` advises against it. */
  isRetired: boolean;
  /** A package installed outside the catalog, by its resource's id: only in the update list. */
  externalResource?: string;
  /** Another language edition is the one on offer. */
  isUnofferedEdition?: boolean;
}

/** Copies that installing removes, because this plugin takes over from them. Once both are installed they are plain duplicates. */
export function replacedSources({ isInstalled, plugin, conflicts }: PluginItem): string[] {
  if (isInstalled || !plugin.replaces) return [];
  const replaced = new Set(plugin.replaces.map(packageIdentity));
  return [...new Set(conflicts.flatMap(({ removal }) => (removal?.kind === "package" && replaced.has(packageIdentity(removal.source)) ? [removal.source] : [])))].sort();
}
/** Copies that stop the install, or that the user has to remove. */
export function blockingConflicts(item: PluginItem): readonly PackageConflict[] {
  const replaced = new Set(replacedSources(item));
  return replaced.size === 0 ? item.conflicts : item.conflicts.filter(({ removal }) => !(removal?.kind === "package" && replaced.has(removal.source)));
}

export function canInstall(item: PluginItem): boolean {
  if (item.isRetired || item.externalResource !== undefined || item.isUnofferedEdition) return false;
  if (item.bundled) return item.bundled.state === "notInstalled" || item.bundled.state === "legacySymlink";
  return !item.isInstalled && blockingConflicts(item).length === 0;
}
export function canRemove({ plugin, bundled, isInstalled }: PluginItem): boolean {
  if (plugin.isRequired) return false;
  return bundled ? bundled.state === "installed" || bundled.state === "outdated" : isInstalled;
}
/** Update All and the plain Update button leave out a skill the user edited: that one is compared first. */
export const allowsPlainUpdate = ({ hasUpdate, modifiedSkill }: PluginItem): boolean => hasUpdate && !modifiedSkill;
export const canRemoveDuplicates = (item: PluginItem): boolean => !item.bundled && blockingConflicts(item).some(({ removal }) => removal !== undefined && removal.kind !== "manual");
/** A setting that is listed among the plugins: it has no files and no switch in the installed list. */
export const isFeature = ({ plugin }: PluginItem): boolean => plugin.source.startsWith("bundled:feature:");

export function isVisibleInCatalog(item: PluginItem): boolean {
  if (item.externalResource !== undefined || item.plugin.isRequired || item.isUnofferedEdition) return false;
  return !item.isRetired || item.isInstalled || item.isBusy || item.error !== undefined;
}

export function statusLabel(item: PluginItem): string {
  if (blockingConflicts(item).length > 0) return t("hub.plugins.duplicate.badge");
  switch (item.bundled?.state) {
    case "outdated": return t("status.extensions.state.outdated");
    case "legacySymlink": return t("status.extensions.badge.legacySymlink");
    case "developerOverride": return t("status.extensions.badge.developerOverride");
    case "conflict": return t("status.extensions.badge.conflict");
    default: return item.isInstalled ? t("hub.plugins.detail.installed") : t("hub.plugins.detail.notInstalled");
  }
}

export function statusTone(item: PluginItem): StatusTone {
  if (blockingConflicts(item).length > 0) return "warning";
  switch (item.bundled?.state) {
    case "conflict": return "error";
    case "legacySymlink": case "outdated": return "warning";
    default: return "neutral";
  }
}

export function statusExplanation(item: PluginItem): string | undefined {
  const { modifiedSkill, bundled, isInstalled } = item;
  if (modifiedSkill) return modifiedSkill.fingerprint === null ? t("hub.skills.unverified") : t("hub.skills.reviewAtTop");
  const blocking = blockingConflicts(item);
  if (blocking.length > 0) {
    const owners = [...new Set(blocking.map(({ ownerPath }) => ownerPath))].sort().join("\n");
    return isInstalled ? t("hub.plugins.duplicate.installed", owners) : t("hub.plugins.duplicate.blocked", owners);
  }
  if (bundled?.state === "developerOverride") return t("status.extensions.state.developerOverride", bundled.target);
  if (bundled?.state === "conflict") return t("status.extensions.state.conflict", bundled.reason);
  if (bundled?.state === "legacySymlink") return t("status.extensions.state.legacySymlink");
  const [replaced] = replacedSources(item);
  if (replaced === undefined) return undefined;
  const known = CURATED.find(({ source }) => packageIdentity(source) === packageIdentity(replaced));
  return t("hub.plugins.replace.explanation", known ? t(known.title) : packageIdentity(replaced).replace(/^npm:/, ""));
}

/** One line at a time: what runs, else what went wrong, else what worked. */
export function messageOf({ progress, error, success }: PluginItem): { tone: StatusTone; text: string } | undefined {
  if (progress !== undefined) return { tone: "neutral", text: progress };
  if (error !== undefined) return { tone: "error", text: error };
  return success === undefined ? undefined : { tone: "success", text: success };
}

export const metaLine = ({ plugin, version }: PluginItem): string => [t(CATEGORY_KEY[plugin.category]), providerOf(plugin), version && `v${version}`].filter(Boolean).join(DOT);

/**
 * Editions the catalog does not offer (`PickyPluginLanguageEditions`). Someone who has one keeps seeing that one only, so a change
 * of language does not bring the plugin back as something to install. Else the app's language decides, then English.
 */
export function unofferedEditions(items: readonly PluginItem[], language: string): ReadonlySet<string> {
  const families = new Map<string, PluginItem[]>();
  for (const item of items) if (item.plugin.edition) families.set(item.plugin.edition.family, [...(families.get(item.plugin.edition.family) ?? []), item]);
  return new Set([...families.values()].flatMap((editions) => {
    const owned = editions.filter(({ isInstalled, isBusy, error }) => isInstalled || isBusy || error !== undefined);
    const written = (code: string): PluginItem | undefined => editions.find(({ plugin }) => plugin.edition!.language === code);
    const kept = owned.length > 0 ? owned : [written(language) ?? written("en") ?? editions[0]!];
    return editions.filter((item) => !kept.includes(item)).map(({ id }) => id);
  }));
}

export interface Filter {
  kind?: ResourceKind;
  category?: Category;
  query: string;
}

export function filterItems(items: readonly PluginItem[], { kind, category, query }: Filter): PluginItem[] {
  const needle = normalizedQuery(query);
  return items.filter((item) => {
    const { id, plugin, title, summary } = item;
    if (!isVisibleInCatalog(item) || (kind && item.kind !== kind) || (category && plugin.category !== category)) return false;
    return [id, title, summary, t(CATEGORY_KEY[plugin.category]), providerOf(plugin), plugin.command].join(" ").toLowerCase().includes(needle);
  });
}

/** The cards on top of a tab. What is installed is managed below; a feature keeps its card, which is where it was turned on. */
export const recommendedCards = (items: readonly PluginItem[], filter: Filter): PluginItem[] => filterItems(items, filter).filter((item) => !item.isInstalled || isFeature(item));

export function recommendedCategories(items: readonly PluginItem[], kind: ResourceKind): Category[] {
  const present = new Set(items.filter((item) => isVisibleInCatalog(item) && !item.isInstalled && item.kind === kind).map(({ plugin }) => plugin.category));
  return CATEGORIES.filter((category) => present.has(category));
}

/** The dashboard's row: what can still be installed first. A card that was just used keeps its place. */
export function dashboardPicks(items: readonly PluginItem[]): PluginItem[] {
  const pool = RECOMMENDED_POOL.flatMap((id) => items.filter((item) => item.id === id && !item.isRetired));
  const isActive = ({ isInstalled, isBusy, success, error }: PluginItem): boolean => !isInstalled || isBusy || success !== undefined || error !== undefined;
  return [...pool.filter(isActive), ...pool.filter((item) => !isActive(item))].slice(0, hubTokens.pluginCatalog.recommendedLimit);
}
