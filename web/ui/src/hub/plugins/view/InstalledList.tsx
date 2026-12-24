/** Everything installed on a tab, and under it what one project folder adds. */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { t } from "../../../i18n";
import { HubTextLink } from "../../components/buttons";
import { HubMenuPicker } from "../../components/menus";
import { HubInlineStatus, HubLoadingRow } from "../../components/states";
import type { InstalledGroup } from "../model/installed";
import { QUIET, rowStatus } from "../model/row-status";
import type { PluginsState } from "../model/state";
import { CountHeading, ToneLink } from "../shared/parts";
import { abbreviated, countText } from "../shared/text";
import type { PageActions } from "./context";
import { GroupCard, Row, rowContext } from "./rows";

const groupTitle = (kind: InstalledGroup["kind"]): string => ({
  catalog: t("hub.plugins.installed.group.catalog"), packages: t("hub.plugins.installed.group.packages"), subagentSkills: t("hub.subagents.group.title"), folder: t("hub.plugins.installed.group.folder"),
})[kind];

export function InstalledList({ groups, total, state, actions }: { groups: readonly InstalledGroup[]; /** Without the search. */ total: number; state: PluginsState; actions: PageActions }): JSX.Element {
  const { model } = actions;
  const { home, port } = model;
  const { kind, query, listing: { agentDir } } = state;
  const isSkills = kind === "skill";
  const subagents = model.subagents.view.value;
  const context = rowContext(model, state, subagents);
  const isSearching = query.trim() !== "";
  return (
    <section class="hp-section">
      <div>
        <CountHeading title={isSkills ? t("hub.plugins.installed.skills") : t("hub.plugins.installed.extensions")} count={countText(total)}>{agentDir !== undefined && <HubTextLink title={t("hub.plugins.installed.openPiFolder")} onPress={() => port.open(agentDir)} />}</CountHeading>
        <p class="hp-section-text">{t("hub.plugins.installed.shared")}</p>
      </div>
      {state.isListing && !state.hasListed && <HubLoadingRow message={t("hub.plugins.installed.loading")} />}
      {state.listError !== undefined && <HubInlineStatus tone="error" message={state.listError} action={{ title: t("hub.plugins.feedback.retry"), onPress: () => void model.refreshList() }} />}
      {groups.length === 0 && state.hasListed && !isSearching && <p class="hp-none">{isSkills ? t("hub.plugins.installed.empty.skills") : t("hub.plugins.installed.empty.extensions")}</p>}
      {groups.map(({ id, kind: from, path, rows }) => (
        <GroupCard
          key={id} title={groupTitle(from)} count={rows.length} isCollapsed={state.collapsed.has(id) && !isSearching} onToggle={() => model.toggleGroup(id)}
          {...(path === undefined ? {} : { folder: { path, home, onOpen: () => port.open(path) } })} {...(from === "subagentSkills" && context.subagents.isOn ? { note: t("hub.subagents.group.installedWith") } : {})}
        >
          {from === "subagentSkills" && !context.subagents.isOn && <div class="hp-off-notice"><HubInlineStatus tone="warning" message={t("hub.subagents.group.off")} /><ToneLink title={t("hub.subagents.group.turnOn")} tone="action" onPress={() => void model.subagents.setEnabled(true)} /></div>}
          {rows.map((row) => <Row key={row.id} row={row} status={rowStatus(row, context)} actions={actions} />)}
        </GroupCard>
      ))}
    </section>
  );
}

const PICKER_WIDTH = 280;

export function FolderList({ groups, state, actions }: { groups: readonly InstalledGroup[]; state: PluginsState; actions: PageActions }): JSX.Element {
  const { model } = actions;
  const isSkills = state.kind === "skill";
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string): void => { const next = new Set(closed); if (!next.delete(id)) next.add(id); setClosed(next); };
  return (
    <section class="hp-section hp-folders">
      <div>
        <CountHeading title={isSkills ? t("hub.plugins.folder.title.skills") : t("hub.plugins.folder.title.extensions")} />
        <p class="hp-section-text">{t("hub.plugins.folder.description")}</p>
        <div class="hp-folder-picker"><span>{t("hub.plugins.folder.picker")}</span><HubMenuPicker label={t("hub.plugins.folder.picker")} width={PICKER_WIDTH} options={state.folders.map((path) => ({ value: path, title: abbreviated(path, model.home) }))} value={state.folder} onChange={(path) => { if (path !== undefined) void model.selectFolder(path); }} /></div>
      </div>
      {groups.length === 0 ? <p class="hp-none">{isSkills ? t("hub.plugins.folder.empty.skills") : t("hub.plugins.folder.empty.extensions")}</p>
        : groups.map(({ id, path, rows }) => <GroupCard key={id} title={path!} count={rows.length} isCollapsed={closed.has(id)} onToggle={() => toggle(id)}>{rows.map((row) => <Row key={row.id} row={row} status={QUIET} actions={actions} isReadOnly />)}</GroupCard>)}
    </section>
  );
}
