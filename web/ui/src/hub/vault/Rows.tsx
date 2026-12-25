/** The list's rows (`PickyHubVaultRow`, `PickyHubVaultGroupRow`). */
import type { JSX } from "preact";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { Spinner } from "../components/buttons";
import { classes, useHub } from "../components/environment";
import { HubEllipsisMenu, HubMenuPicker } from "../components/menus";
import { HubSwitch } from "../components/toggles";
import { plural } from "../components/counted";
import { approvalOf, approvalOptions, approvalPatch, subjectOptions } from "./choices";
import { sourceTitle, subtitle, type SourceGroup } from "./list";
import { Badge } from "./parts";
import type { VaultItem, VaultItemPatch } from "./types";

/** The name's room and the two menus (`PickyHubVaultRow.isCompact`). Narrower, the menus go under the name. */
export const isCompactRow = (width: number, fontScale: number): boolean => width < 340 + 350 * fontScale;

export function ItemRow({ item, missing, isInGroup, now, onOpen, onChange }: { item: VaultItem; missing: string | undefined; isInGroup: boolean; now: number; onOpen: () => void; onChange: (patch: VaultItemPatch) => void }): JSX.Element {
  const { contentWidth, fontScale } = useHub();
  const isCompact = isCompactRow(contentWidth, fontScale);
  const approval = approvalOf(item);
  const width = (points: number): { width?: number } => (isCompact ? {} : { width: points * fontScale });
  const menus = item.enabled && (
    <div class="vt-row-menus">
      <HubMenuPicker label={t("vault.subject.label")} {...width(138)} options={subjectOptions()} value={item.subject} onChange={(subject) => onChange({ subject })} />
      <HubMenuPicker label={t("vault.approval.label")} {...width(210)} options={approvalOptions(approval)} value={approval} onChange={(choice) => onChange(approvalPatch(choice))} />
    </div>
  );
  return (
    <div class={classes("vt-row", isCompact && "vt-compact", isInGroup && "vt-in-group", !item.enabled && "vt-off")} role="group" aria-label={item.name}>
      <div class="vt-row-line">
        <button type="button" class="vt-row-open hb-focus" aria-label={item.name} aria-description={t("vault.row.open")} onClick={onOpen}>
          <span class="vt-tile"><Icon name={item.kind === "login" ? "person.badge.key" : "key.horizontal"} size={16} /></span>
          <span class="vt-row-text">
            <span class="vt-row-name"><span class="hb-cut">{item.name}</span>{item.kind === "login" && item.otp && <Badge text={t("vault.otp.badge")} label={t("vault.otp.badge.accessibility")} />}{missing && <span class="vt-row-missing hb-tone-warning" title={missing}><Icon name="exclamationmark.triangle.fill" size={13} label={missing} /></span>}</span>
            <span class="vt-row-where hb-cut">{subtitle(item, now)}</span>
          </span>
        </button>
        {!isCompact && menus}
        <span title={item.enabled ? t("vault.row.enabled.help.on") : t("vault.row.enabled.help.off")}><HubSwitch label={t("vault.row.enabled")} size="small" isOn={item.enabled} onChange={(enabled) => onChange({ enabled })} /></span>
        <button type="button" class="vt-row-chevron hb-focus" title={t("vault.row.open")} aria-label={t("vault.row.open")} onClick={onOpen}><Icon name="chevron.right" size={12} /></button>
      </div>
      {isCompact && menus}
    </div>
  );
}

export function GroupRow({ group: { source, items }, isOpen, isRemoving, onToggle, onImportAgain, onRemove }: { group: SourceGroup; isOpen: boolean; isRemoving: boolean; onToggle: () => void; onImportAgain: () => void; onRemove: () => void }): JSX.Element {
  const title = sourceTitle(source);
  const count = plural(items.length, "vault.group.count.one", "vault.group.count.other");
  return (
    <div class="vt-row vt-group">
      <div class="vt-row-line">
        <button type="button" class="vt-row-open hb-focus" aria-label={`${title}, ${count}`} aria-expanded={isOpen} aria-description={isOpen ? t("vault.group.collapse") : t("vault.group.expand")} onClick={onToggle}>
          <span class="vt-tile hb-tone-tertiary"><Icon name={source.kind === "file" ? "doc.text" : "globe"} size={16} /></span>
          <span class="vt-row-text"><span class="vt-row-name"><span class="hb-cut">{title}</span></span><span class="vt-row-where">{count}</span></span>
          <Icon name={isOpen ? "chevron.down" : "chevron.right"} size={12} class="hb-tone-tertiary" />
        </button>
        {isRemoving ? <span class="vt-removing"><Spinner size={16} label={t("vault.group.removing")} /></span> : <HubEllipsisMenu label={t("vault.group.menu", title)} actions={[{ title: t("vault.group.importAgain"), onSelect: onImportAgain }, { title: plural(items.length, "vault.group.remove.one", "vault.group.remove.other"), isDestructive: true, onSelect: onRemove }]} />}
      </div>
    </div>
  );
}
