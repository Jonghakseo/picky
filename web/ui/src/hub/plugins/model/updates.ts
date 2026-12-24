/** The update card above the tabs (`PickyHubPluginUpdates`). */
import { t } from "../../../i18n";
import { DOT, counted } from "../shared/text";
import type { PluginItem } from "./item";

export type UpdateState = { kind: "idle" | "queued" | "updating" | "updated" } | { kind: "failed"; message: string };
export interface UpdateEntry {
  item: PluginItem;
  state: UpdateState;
}
export interface Bulk {
  waiting: readonly string[];
  done: number;
  total: number;
}
export type Updates =
  /** The first look since launch: nothing is known yet. */
  | { phase: "checking" }
  | { phase: "ready"; entries: UpdateEntry[] }
  | { phase: "updatingAll"; done: number; total: number; entries: UpdateEntry[] }
  | { phase: "allUpdated"; count: number };

export interface UpdatesInput {
  items: readonly PluginItem[];
  /** Updated since the page was opened: their rows read "Done" instead of vanishing. */
  updated: readonly string[];
  bulk?: Bulk;
  isFirstCheck: boolean;
}

function stateOf(item: PluginItem, isDone: boolean, bulk: Bulk | undefined): UpdateState {
  if (isDone) return { kind: "updated" };
  if (item.isBusy) return { kind: "updating" };
  if (bulk?.waiting.includes(item.id)) return { kind: "queued" };
  return item.error === undefined ? { kind: "idle" } : { kind: "failed", message: item.error };
}

export function updatesCard({ items, updated, bulk, isFirstCheck }: UpdatesInput): Updates | undefined {
  const entries = items.flatMap((item): UpdateEntry[] => {
    const isDone = updated.includes(item.id) && !item.hasUpdate;
    return item.hasUpdate || isDone ? [{ item, state: stateOf(item, isDone, bulk) }] : [];
  });
  if (bulk) return { phase: "updatingAll", done: bulk.done, total: bulk.total, entries };
  if (entries.length === 0) return isFirstCheck ? { phase: "checking" } : undefined;
  return pending(entries).length === 0 ? { phase: "allUpdated", count: entries.length } : { phase: "ready", entries };
}
export const pending = (entries: readonly UpdateEntry[]): UpdateEntry[] => entries.filter(({ state }) => state.kind !== "updated");

export function kindSummary(entries: readonly UpdateEntry[]): string {
  const waiting = pending(entries);
  const extensions = waiting.filter(({ item }) => item.kind === "extension").length;
  const skills = waiting.length - extensions;
  return [
    extensions > 0 && counted("hub.plugins.updates.extensionCount.one", "hub.plugins.updates.extensionCount.other", extensions), skills > 0 && counted("hub.plugins.updates.skillCount.one", "hub.plugins.updates.skillCount.other", skills),
  ].filter(Boolean).join(DOT);
}

export function versionText({ item, state }: UpdateEntry): string | undefined {
  const isDone = state.kind === "updated";
  if (item.bundled) return isDone ? undefined : t("hub.plugins.updates.bundledVersion");
  if (item.version === undefined) return undefined;
  return !isDone && item.latestVersion !== undefined ? `v${item.version} \u2192 v${item.latestVersion}` : `v${item.version}`;
}
