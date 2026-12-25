/** One plugin as the page draws it (`PickyHubPluginItem`). What may be done with it is the Host's answer (agentd/src/host/plugins/decisions.ts). */
import { t } from "../../../i18n";
import type { StatusTone } from "../../components/states";
import { DOT, normalizedQuery } from "../shared/text";
import type { CatalogPlugin, Category, CategoryId, PackageConflict, PluginState, ResourceKind } from "./catalog";

export interface PluginItem extends Pick<PluginState, "isInstalled" | "canInstall" | "canRemove" | "hasUpdate" | "allowsBulkUpdate" | "canRemoveDuplicates" | "isVisible" | "replacedSources" | "blockingOwners"> {
  id: string;
  plugin: CatalogPlugin;
  category?: Category;
  kind: ResourceKind;
  title: string;
  summary: string;
  version?: string;
  /** The package as Pi's settings have it, which is what a removal must name. */
  installedSource?: string;
  error?: string;
  success?: string;
  progress?: string;
  latestVersion?: string;
  isBusy: boolean;
  /** Set for what ships with Picky. */
  bundled?: PluginState["bundled"];
  /** The user edited it. The fingerprint names the text that was reviewed; null when the folder cannot be read. */
  modifiedSkill?: NonNullable<PluginState["bundled"]>["modifiedSkill"];
  /** Other installed copies of its tools or skills. */
  conflicts: readonly PackageConflict[];
  /** The title of the plugin an install takes over from. */
  replacedTitle?: string;
  /** Its place among the dashboard's cards, if it has one. */
  dashboardPlace?: number;
  /** A package installed outside the catalog, by its resource's id: only in the update list. */
  externalResource?: string;
}

/** A setting that is listed among the plugins: it has no files and no switch in the installed list. */
export const isFeature = ({ plugin }: PluginItem): boolean => plugin.bundled === "feature";

export function statusLabel(item: PluginItem): string {
  if (item.blockingOwners.length > 0) return t("hub.plugins.duplicate.badge");
  switch (item.bundled?.state) {
    case "outdated": return t("status.extensions.state.outdated");
    case "legacySymlink": return t("status.extensions.badge.legacySymlink");
    case "developerOverride": return t("status.extensions.badge.developerOverride");
    case "conflict": return t("status.extensions.badge.conflict");
    default: return item.isInstalled ? t("hub.plugins.detail.installed") : t("hub.plugins.detail.notInstalled");
  }
}

export function statusTone(item: PluginItem): StatusTone {
  if (item.blockingOwners.length > 0) return "warning";
  switch (item.bundled?.state) {
    case "conflict": return "error";
    case "legacySymlink": case "outdated": return "warning";
    default: return "neutral";
  }
}

export function statusExplanation(item: PluginItem): string | undefined {
  const { modifiedSkill, bundled, isInstalled } = item;
  if (modifiedSkill) return modifiedSkill.fingerprint === null ? t("hub.skills.unverified") : t("hub.skills.reviewAtTop");
  if (item.blockingOwners.length > 0) {
    const owners = item.blockingOwners.join("\n");
    return isInstalled ? t("hub.plugins.duplicate.installed", owners) : t("hub.plugins.duplicate.blocked", owners);
  }
  if (bundled?.state === "developerOverride") return t("status.extensions.state.developerOverride", bundled.target ?? "");
  if (bundled?.state === "conflict") return t("status.extensions.state.conflict", bundled.reason ?? "");
  if (bundled?.state === "legacySymlink") return t("status.extensions.state.legacySymlink");
  return item.replacedTitle === undefined ? undefined : t("hub.plugins.replace.explanation", item.replacedTitle);
}

/** One line at a time: what runs, else what went wrong, else what worked. */
export function messageOf({ progress, error, success }: PluginItem): { tone: StatusTone; text: string } | undefined {
  if (progress !== undefined) return { tone: "neutral", text: progress };
  if (error !== undefined) return { tone: "error", text: error };
  return success === undefined ? undefined : { tone: "success", text: success };
}

const categoryTitle = ({ category }: PluginItem): string => (category ? t(category.title) : "");
export const metaLine = (item: PluginItem): string => [categoryTitle(item), item.plugin.provider, item.version && `v${item.version}`].filter(Boolean).join(DOT);

export interface Filter {
  kind?: ResourceKind;
  category?: CategoryId;
  query: string;
}

export function filterItems(items: readonly PluginItem[], { kind, category, query }: Filter): PluginItem[] {
  const needle = normalizedQuery(query);
  return items.filter((item) => {
    const { id, plugin, title, summary } = item;
    if (!item.isVisible || (kind && item.kind !== kind) || (category && plugin.category !== category)) return false;
    return [id, title, summary, categoryTitle(item), plugin.provider, plugin.command].join(" ").toLowerCase().includes(needle);
  });
}

/** The cards on top of a tab. What is installed is managed below; a feature keeps its card, which is where it was turned on. */
export const recommendedCards = (items: readonly PluginItem[], filter: Filter): PluginItem[] => filterItems(items, filter).filter((item) => !item.isInstalled || isFeature(item));

/** Those with a card, in the catalog's order. */
export function recommendedCategories(items: readonly PluginItem[], kind: ResourceKind, categories: readonly Category[]): Category[] {
  const present = new Set(items.filter((item) => item.isVisible && !item.isInstalled && item.kind === kind).map(({ plugin }) => plugin.category));
  return categories.filter(({ id }) => present.has(id));
}

/** The dashboard's row, in the Host's order. */
export const dashboardPicks = (items: readonly PluginItem[]): PluginItem[] => items.filter(({ dashboardPlace }) => dashboardPlace !== undefined).sort((one, other) => one.dashboardPlace! - other.dashboardPlace!);
