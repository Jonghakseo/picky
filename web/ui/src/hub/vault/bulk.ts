/** One change for everything the list shows (`PickyVaultBulkTarget`, `PickyVaultBulkChange`). */
import { t } from "../../i18n";
import { approvalOf, approvalPatch, type ApprovalChoice, type Subject } from "./choices";
import { sections, type VaultTab } from "./list";
import type { BatchOutcome, VaultItem, VaultItemsPatch } from "./types";

/** Fixed when the dialog opens: the count it names is the count it changes. */
export interface BulkTarget {
  tab: VaultTab;
  query: string;
  items: VaultItem[];
  /** Inside closed groups, where the user does not see their rows. */
  folded: number;
}
export function bulkTarget(items: readonly VaultItem[], tab: VaultTab, query: string, open: ReadonlySet<string>): BulkTarget {
  const { rows, groups } = sections(items, tab, query);
  return { tab, query: query.trim(), items: [...rows, ...groups.flatMap((group) => group.items)], folded: groups.filter(({ key }) => !open.has(key)).reduce((sum, group) => sum + group.items.length, 0) };
}
export const hasOtp = ({ items }: BulkTarget): boolean => items.some((item) => item.kind === "login" && item.otp !== undefined);

export function targetText({ tab, query, items: { length }, folded }: BulkTarget): string {
  const what = query === ""
    ? { all: t("vault.bulk.target.all", length), enabled: t("vault.bulk.target.enabled", length), disabled: t("vault.bulk.target.disabled", length) }[tab]
    : { all: t("vault.bulk.target.search.all", query, length), enabled: t("vault.bulk.target.search.enabled", query, length), disabled: t("vault.bulk.target.search.disabled", query, length) }[tab];
  return folded > 0 ? `${what} ${t("vault.bulk.target.folded", folded)}` : what;
}

/** What is left out stays as each item has it. */
export interface BulkChange {
  enabled?: boolean;
  subject?: Subject;
  approval?: ApprovalChoice;
}
export const bulkPatch = ({ enabled, subject, approval }: BulkChange): VaultItemsPatch => ({ ...(enabled === undefined ? {} : { enabled }), ...(subject ? { subject } : {}), ...(approval ? approvalPatch(approval) : {}) });

/** Before many items open to agents at once: how many, and whether some are then used without asking. */
export function turnOnWarning({ enabled, approval }: BulkChange, { items }: BulkTarget): string | undefined {
  const turnedOn = enabled ? items.filter((item) => !item.enabled) : [];
  if (turnedOn.length === 0) return undefined;
  const direct = turnedOn.filter((item) => (approval ?? approvalOf(item)) === "direct").length;
  if (direct === 0) return t("vault.bulk.turnsOn", turnedOn.length);
  return direct === turnedOn.length ? t("vault.bulk.turnsOn.direct", turnedOn.length) : t("vault.bulk.turnsOn.someDirect", turnedOn.length, direct);
}

/** What the page says afterwards; nothing when all of it went through. */
export const bulkNote = ({ done, failed }: BatchOutcome): string | undefined => (failed === 0 ? undefined : done > 0 ? t("vault.bulk.partial", done, failed) : t("vault.bulk.failed"));
export const removalNote = ({ done, failed }: BatchOutcome): string | undefined => (failed === 0 ? undefined : done > 0 ? t("vault.group.remove.partial", done, failed) : t("vault.group.remove.failed"));
