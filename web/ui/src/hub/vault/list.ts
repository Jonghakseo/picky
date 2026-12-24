/** The list: tabs, search, groups of what an import brought in, and the words of a row (`PickyVaultListSections`, `PickyVaultListPresentation`). */
import { t } from "../../i18n";
import { relativeText } from "../statistics/calendar";
import type { VaultItem, VaultItemPatch, VaultSource } from "./types";

export const VAULT_TABS = ["all", "enabled", "disabled"] as const;
export type VaultTab = (typeof VAULT_TABS)[number];
const isIn = (tab: VaultTab, { enabled }: VaultItem): boolean => tab === "all" || enabled === (tab === "enabled");
export const tabTitle = (tab: VaultTab, items: readonly VaultItem[]): string => {
  const count = items.filter((item) => isIn(tab, item)).length;
  return { all: t("vault.tab.all", count), enabled: t("vault.tab.enabled", count), disabled: t("vault.tab.disabled", count) }[tab];
};
export const usernameOf = (item: VaultItem): string => (item.kind === "login" ? item.target.username : "");

/** By name, host and username, in any case. */
export function matching(items: readonly VaultItem[], tab: VaultTab, query: string): VaultItem[] {
  const wanted = query.trim().toLocaleLowerCase();
  return items.filter((item) => isIn(tab, item) && [item.name, ...item.target.hosts, usernameOf(item)].some((text) => text.toLocaleLowerCase().includes(wanted)));
}

export const sourceKey = ({ kind, label = "" }: VaultSource): string => `${kind}|${label}`;
export const sourceTitle = ({ kind, label }: VaultSource): string => (kind === "file" ? t("vault.group.file") : label ? t("vault.group.chrome.named", label) : t("vault.group.chrome"));
export interface SourceGroup {
  key: string;
  source: VaultSource;
  /** Switched off, by name. */
  items: VaultItem[];
}
export interface Sections {
  rows: VaultItem[];
  groups: SourceGroup[];
}
/**
 * What is off and came from an import folds into one row for its source, so hundreds of logins do not bury those in use. A search
 * shows every match as a row, to be found and switched on without opening a group.
 */
export function sections(items: readonly VaultItem[], tab: VaultTab, query: string): Sections {
  const matches = matching(items, tab, query);
  if (query.trim() !== "") return { rows: matches, groups: [] };
  const isFolded = ({ enabled, source }: VaultItem): boolean => !enabled && source !== undefined;
  const groups = new Map<string, SourceGroup>();
  for (const item of matches.filter(isFolded)) {
    const key = sourceKey(item.source!);
    if (!groups.has(key)) groups.set(key, { key, source: item.source!, items: [] });
    groups.get(key)!.items.push(item);
  }
  const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: "accent" });
  for (const group of groups.values()) group.items.sort((one, other) => compare(one.name, other.name) || (one.id < other.id ? -1 : 1));
  // Chrome's profiles by name, one without a name first, then the file.
  const rank = ({ kind }: VaultSource): number => (kind === "file" ? 1 : 0);
  return { rows: matches.filter((item) => !isFolded(item)), groups: [...groups.values()].sort(({ source: one }, { source: other }) => rank(one) - rank(other) || compare(one.label ?? "", other.label ?? "")) };
}

// MARK: Words

export function hostsText({ target: { hosts } }: VaultItem): string {
  const [first, ...more] = hosts;
  return first === undefined ? t("vault.row.hosts.any") : more.length > 0 ? t("vault.row.hosts.more", first, more.length) : first;
}
export const subtitle = (item: VaultItem, now: number): string => [hostsText(item), usernameOf(item), item.lastUsedAt && t("vault.row.lastUsed", relativeText(Date.parse(item.lastUsedAt), now, true))].filter(Boolean).join(" \u00b7 ");
/** What this computer lacks. Without the value nothing works, so it is said first. */
export const missingNote = (id: string, { withoutValue, withoutOtp }: { withoutValue: readonly string[]; withoutOtp: readonly string[] }): string | undefined => (withoutValue.includes(id) ? t("vault.row.missingValue") : withoutOtp.includes(id) ? t("vault.row.missingOtp") : undefined);

type Token = Extract<VaultItem, { kind: "token" }>;
export const destinationText = ({ target: { hosts } }: Token): string => (hosts.length > 0 ? hosts.join(", ") : t("vault.detail.hosts.any"));
export const attachText = ({ target: { header, prefix } }: Token): string => `${header}: ${prefix}${t("vault.field.tokenPlaceholder")}`;
export const requestsText = ({ target: { methods, pathPrefixes } }: Token): string => `${methods?.join(", ") || t("vault.detail.requests.anyMethod")} \u00b7 ${pathPrefixes?.map((prefix) => `${prefix}*`).join(", ") || t("vault.detail.requests.anyPath")}`;

// MARK: Changes on their way

/** The item as it will be once the Host has taken the change. */
export function applied(item: VaultItem, { askTimeoutSeconds: limit, otp, note, ...patch }: VaultItemPatch): VaultItem {
  const next = { ...item, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) } as VaultItem;
  if (limit === null) delete next.askTimeoutSeconds;
  else if (limit !== undefined) next.askTimeoutSeconds = limit;
  if (note !== undefined) {
    if (note) next.note = note;
    else delete next.note;
  }
  if (next.kind === "login" && otp !== undefined) {
    if (otp === null) delete next.otp;
    else {
      const { askTimeoutSeconds, ...rest } = { ...(next.otp ?? { approval: "notify" as const, notifySeconds: 5 }), ...otp };
      next.otp = { ...rest, ...(askTimeoutSeconds ? { askTimeoutSeconds } : {}) } as NonNullable<typeof next.otp>;
    }
  }
  return next;
}
