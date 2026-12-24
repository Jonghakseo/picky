/** What an installed row says about itself, and its menu (`PickyHubInstalledRowStatus`, `PickyHubInstalledMenuEntry`). */
import type { SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import type { TextTone } from "../../components/cards";
import type { StatusTone } from "../../components/states";
import { DOT, abbreviated, isInside } from "../shared/text";
import { displayName, itemOf, matchesItem, type InstalledRow } from "./installed";
import { allowsPlainUpdate, canRemove, canRemoveDuplicates, messageOf, statusExplanation, statusLabel, statusTone, type PluginItem } from "./item";
import type { PluginResource } from "./types";

export interface RowMessage {
  tone: StatusTone;
  text: string;
}
export interface RowLabel {
  icon: SymbolName;
  tone: TextTone;
  text: string;
}
export interface RowStatus {
  isBusy: boolean;
  /** Its feature is off, so it cannot be used whatever its own switch says. */
  isUnavailable: boolean;
  hasUpdate: boolean;
  label?: RowLabel;
  messages: RowMessage[];
  /** Which one Pi uses instead. */
  shadow?: string;
}
export const QUIET: RowStatus = { isBusy: false, isUnavailable: false, hasUpdate: false, messages: [] };

/** What the rows need to know besides themselves. */
export interface RowContext {
  items: readonly PluginItem[];
  /** The user's and the chosen folder's. */
  resources: readonly PluginResource[];
  updateSources: readonly string[];
  busyResources: readonly string[];
  resourceErrors: Readonly<Record<string, string>>;
  subagents: { isOn: boolean; isToggling: boolean; problem?: string };
  home?: string;
}

const STATE: Record<StatusTone, Omit<RowLabel, "text">> = {
  error: { icon: "exclamationmark.triangle.fill", tone: "danger" }, warning: { icon: "exclamationmark.circle", tone: "warning" }, success: { icon: "checkmark.circle.fill", tone: "success" }, neutral: { icon: "info.circle", tone: "tertiary" },
};

function labelOf(row: InstalledRow, hasUpdate: boolean): RowLabel | undefined {
  const { origin, resource } = row;
  const off: RowLabel = { icon: "pause.circle", tone: "tertiary", text: t("hub.plugins.installed.state.off") };
  if (origin.kind === "subagents") return origin.isOn ? undefined : off;
  if (resource && !resource.enabled) return off;
  if (resource?.loadError !== undefined) return { ...STATE.error, text: t("hub.plugins.installed.state.failed") };
  if (resource?.shadowedBy) return { ...STATE.warning, text: t("hub.plugins.installed.state.shadowed") };
  const item = itemOf(row);
  if (item && statusExplanation(item) !== undefined) return { ...STATE[statusTone(item)], text: statusLabel(item) };
  return hasUpdate ? { icon: "arrow.down.circle", tone: "action", text: t("status.extensions.state.outdated") } : undefined;
}

/** Named the way the list names it, else by its path. */
function winnerName(path: string, { resources, items, home }: RowContext): string {
  const winner = resources.find((resource) => path === resource.path || isInside(path, resource.path));
  if (!winner) return abbreviated(path, home);
  const item = items.find((candidate) => candidate.externalResource === undefined && matchesItem(winner, candidate));
  if (item) return t("hub.plugins.installed.group.catalog") + DOT + item.title;
  const group = winner.scope === "project" ? t("hub.plugins.folder.group") : winner.origin === "package" ? t("hub.plugins.installed.group.packages") : t("hub.plugins.installed.group.folder");
  return group + DOT + displayName(winner);
}

export function rowStatus(row: InstalledRow, context: RowContext): RowStatus {
  const { origin, resource } = row;
  const { subagents, items } = context;
  const item = itemOf(row);
  // A package outside the catalog that is being changed has its state where the update list has it.
  const external = item || !resource ? undefined : items.find(({ externalResource }) => externalResource === resource.id);
  const messages: RowMessage[] = [];
  if (origin.kind === "subagents" && subagents.problem !== undefined) messages.push({ tone: "error", text: subagents.problem });
  const explanation = item && statusExplanation(item);
  if (item && explanation !== undefined) messages.push({ tone: statusTone(item), text: explanation });
  const message = item && messageOf(item);
  if (message) messages.push(message);
  if (external?.error !== undefined) messages.push({ tone: "error", text: external.error });
  const refused = resource && context.resourceErrors[resource.id];
  if (refused !== undefined) messages.push({ tone: "error", text: refused });
  const hasUpdate = item ? item.hasUpdate : resource?.origin === "package" && resource.scope === "user" && context.updateSources.includes(resource.source);
  return {
    isBusy: (origin.kind === "subagents" && subagents.isToggling) || (resource !== undefined && context.busyResources.includes(resource.id)) || item?.isBusy === true || external?.isBusy === true,
    isUnavailable: origin.kind === "subagentSkill" && !subagents.isOn,
    hasUpdate, label: labelOf(row, hasUpdate), messages,
    ...(resource?.shadowedBy ? { shadow: t("hub.plugins.installed.shadowedBy", winnerName(resource.shadowedBy.path, context)) } : {}),
  };
}

/** The red line of a failed load, else what is used instead, else what the row is. */
export function secondLine({ resource, summary }: InstalledRow, { shadow }: RowStatus): { kind: "error" | "shadow" | "summary"; text: string } | undefined {
  if (resource?.enabled && resource.loadError !== undefined) return { kind: "error", text: resource.loadError };
  if (resource?.enabled && shadow !== undefined) return { kind: "shadow", text: shadow };
  return summary ? { kind: "summary", text: summary } : undefined;
}

export type RowCommand = "detail" | "update" | "cronJobs" | "cronSetup" | "duplicates" | "reload" | "reveal" | "remove" | "trash";
/** How a resource can go. A subagent skill belongs to its feature. */
export const removalOf = (row: InstalledRow): PluginResource["removal"] => (row.origin.kind === "subagentSkill" ? "none" : (row.resource?.removal ?? "none"));

export function rowCommands(row: InstalledRow, { hasUpdate }: RowStatus): RowCommand[] {
  const { origin, resource } = row;
  if (origin.kind === "subagents") return [];
  const always: (RowCommand | false)[] = ["detail"];
  const files: (RowCommand | false)[] = [resource?.loadError !== undefined && "reload", resource !== undefined && "reveal"];
  if (origin.kind === "catalog") {
    const { item } = origin;
    const isCron = item.plugin.isRequired === true;
    return [...always, allowsPlainUpdate(item) && "update", isCron && "cronJobs", isCron && "cronSetup", canRemoveDuplicates(item) && "duplicates", ...files, canRemove(item) && "remove"].filter((command): command is RowCommand => command !== false);
  }
  const removal = removalOf(row);
  return [...always, hasUpdate && "update", ...files, removal === "package" && "remove", removal === "trash" && "trash"].filter((command): command is RowCommand => command !== false);
}

export function commandTitle(command: RowCommand): string {
  switch (command) {
    case "detail": return t("hub.plugins.card.detail");
    case "update": return t("hub.plugins.card.update");
    case "cronJobs": return t("hub.plugins.card.viewJobs");
    case "cronSetup": return t("hub.plugins.card.setupDaemon");
    case "duplicates": return t("hub.plugins.duplicate.remove");
    case "reload": return t("hub.plugins.installed.action.reload");
    case "reveal": return t("hub.plugins.installed.action.showInFinder");
    case "remove": return t("hub.plugins.card.remove");
    case "trash": return t("hub.plugins.installed.action.trash");
  }
}
export const isDestructive = (command: RowCommand): boolean => command === "remove" || command === "trash";
