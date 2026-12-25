/** Rows and groups of what is installed (`PickyHubInstalledRowView`, `PickyHubInstalledGroupCard`). */
import type { ComponentChildren, JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, HubTextLink, Spinner } from "../../components/buttons";
import { classes } from "../../components/environment";
import { HubFitRow, HubMiddleCut } from "../../components/fit";
import { HubEllipsisMenu } from "../../components/menus";
import { HubInlineStatus } from "../../components/states";
import { HubSwitch } from "../../components/toggles";
import { canToggle, isRequired, isRowOn, type InstalledRow } from "../model/installed";
import { commandTitle, isDestructive, rowCommands, secondLine, type RowCommand, type RowContext, type RowStatus } from "../model/row-status";
import type { PluginsState } from "../model/state";
import type { PluginsModel } from "../model/store";
import type { SubagentsView } from "../model/subagents";
import { IconTile, StateLabel } from "../shared/parts";
import { abbreviated, countText } from "../shared/text";
import type { PageActions } from "./context";

export function rowContext({ home, items }: PluginsModel, state: PluginsState, subagents: SubagentsView): RowContext {
  return {
    items: items.value, resources: [...state.listing.resources, ...(state.listing.folder?.resources ?? [])], updateSources: state.host.updates?.sources ?? [], busyResources: state.busyResources, resourceErrors: state.resourceErrors, home,
    subagents: { isOn: subagents.state?.enabled ?? true, isToggling: subagents.isToggling, problem: subagents.toggleProblem },
  };
}

function runCommand(command: RowCommand, { origin, resource }: InstalledRow, actions: PageActions): void {
  const { model } = actions;
  const item = origin.kind === "catalog" ? origin.item : undefined;
  switch (command) {
    case "detail": return item ? actions.showPlugin(item) : actions.showResource(resource!);
    case "update": { const target = item ?? model.item(resource!.id); return target && void model.update(target); }
    case "cronJobs": return actions.showSchedule();
    case "cronSetup": return void model.setUp(item!.id);
    case "duplicates": return void model.removeDuplicates(item!.id);
    case "reload": return model.reloader.reload();
    case "reveal": return model.port.reveal(resource!.path);
    case "remove": return item ? actions.askRemove(item) : actions.askRemovePackage(resource!);
    case "trash": return actions.askTrash(resource!);
  }
}

export function Row({ row, status, actions, isReadOnly = false }: { row: InstalledRow; status: RowStatus; actions: PageActions; isReadOnly?: boolean }): JSX.Element {
  const { model } = actions;
  const { title, version, resource } = row;
  const isOn = isRowOn(row);
  const isDimmed = !isOn || status.isUnavailable;
  const second = secondLine(row, status);
  const isSubagents = row.origin.kind === "subagents";
  const commands = rowCommands(row, status);
  const toggle = (next: boolean): void => void (isSubagents ? model.subagents.setEnabled(next) : model.setEnabled(resource!, next));
  return (
    <div class={classes("hp-row", isDimmed && "hp-row-off")} id={`installed-row:${row.id}`} role="group" aria-label={title}>
      <div class="hp-row-main">
        <IconTile icon={row.icon} size={18} />
        <div class="hp-row-text">
          <HubFitRow class="hp-row-title">
            <strong>{title}</strong>
            {version && <small class="hb-selectable">v{version}</small>}
            {isRequired(row) && <span class="hp-required"><Icon name="lock.fill" size={10} />{t("hub.plugins.installed.required.badge")}</span>}
            {status.label && <StateLabel {...status.label} />}
          </HubFitRow>
          {second && <p class={`hp-row-second hp-row-${second.kind} hb-selectable`} title={second.text}>{second.text}</p>}
          {isRequired(row) && <p class="hb-caption hb-tone-tertiary">{t("hub.plugins.installed.required.reason")}</p>}
        </div>
        <div class="hp-row-end">
          {status.isBusy ? <Spinner size={16} label={t("hub.plugins.detail.actionInProgress")} /> : !isReadOnly && canToggle(row) && (
            <>
              {isSubagents && <HubButton title={t("hub.subagents.row.settings")} icon="slider.horizontal.3" role="secondary" onPress={actions.showRoles} />}
              <span title={t("hub.plugins.installed.toggle.help")}><HubSwitch label={t("hub.plugins.installed.toggle.accessibility", title)} size="small" isOn={isOn} onChange={toggle} /></span>
            </>
          )}
          {commands.length > 0 && <HubEllipsisMenu label={t("hub.plugins.installed.more", title)} actions={commands.map((command) => ({ title: commandTitle(command), isDestructive: isDestructive(command), onSelect: () => runCommand(command, row, actions) }))} />}
        </div>
      </div>
      {status.messages.length > 0 && <div class="hp-row-messages">{status.messages.map(({ tone, text }) => <HubInlineStatus key={tone + text} tone={tone} message={text} />)}</div>}
    </div>
  );
}

export interface GroupCardProps {
  title: string;
  count: number;
  /** The folder the group is, with a way to open it. */
  folder?: { path: string; home?: string; onOpen: () => void };
  note?: string;
  isCollapsed: boolean;
  onToggle: () => void;
  children: ComponentChildren;
}
export function GroupCard({ title, count, folder, note, isCollapsed, onToggle, children }: GroupCardProps): JSX.Element {
  return (
    <section class="hb-card hp-group">
      <header>
        <button type="button" class="hb-focus" aria-expanded={!isCollapsed} onClick={onToggle}><span class="hp-chevron"><Icon name={isCollapsed ? "chevron.right" : "chevron.down"} size={12} /></span><b>{title}</b><span class="hp-group-count">{countText(count)}</span></button>
        {folder && <><HubMiddleCut text={abbreviated(folder.path, folder.home)} /><HubTextLink title={t("hub.plugins.installed.group.open")} label={`${t("hub.plugins.installed.group.open")} ${folder.path}`} onPress={folder.onOpen} /></>}
        {note && <span class="hp-group-note hb-cut">{note}</span>}
      </header>
      {!isCollapsed && children}
    </section>
  );
}
