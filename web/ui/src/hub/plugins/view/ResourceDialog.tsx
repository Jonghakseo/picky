/** Details of a package or a folder outside the catalog (`PickyHubInstalledResourceDetailDialog`). */
import type { JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubFitRow } from "../../components/fit";
import { HubModalHeader } from "../../components/modal";
import { HubInlineStatus } from "../../components/states";
import { HubSwitch } from "../../components/toggles";
import { canToggle, originOf, resourceRow } from "../model/installed";
import { removalOf, rowStatus } from "../model/row-status";
import type { PluginResource } from "../model/types";
import { DOT, abbreviated, parentOf } from "../shared/text";
import type { PageActions } from "./context";
import { rowContext } from "./rows";

function metaOf({ scope, origin, version, baseDir, path }: PluginResource, folder: string | undefined, home: string | undefined): string {
  if (scope === "project") return t("hub.plugins.folder.group") + DOT + abbreviated(folder ?? baseDir ?? path, home);
  if (origin === "package") return [t("hub.plugins.installed.group.packages"), version && `v${version}`].filter(Boolean).join(DOT);
  return t("hub.plugins.installed.group.folder") + DOT + abbreviated(baseDir ?? parentOf(path), home);
}

const provides = ({ kind, skills, commands, tools, events }: PluginResource): [label: string, names: string][] => ([
  [t("hub.plugins.installed.detail.skills"), kind === "skill" ? skills.map((name) => `/skill:${name}`) : []],
  [t("hub.plugins.installed.detail.commands"), commands.map((name) => `/${name}`)], [t("hub.plugins.installed.detail.tools"), tools], [t("hub.plugins.installed.detail.events"), events],
] as [string, string[]][]).filter(([, names]) => names.length > 0).map(([label, names]) => [label, names.join(", ")]);

export function ResourceDialog({ opened, actions, onClose }: { opened: PluginResource; actions: PageActions; onClose: () => void }): JSX.Element {
  const { model } = actions;
  const { home } = model;
  const state = model.state.value;
  const context = rowContext(model, state, model.subagents.view.value);
  // As the list has it now: a switch or a reload shows here too.
  const resource = context.resources.find(({ id, kind }) => id === opened.id && kind === opened.kind) ?? opened;
  const row = resourceRow(resource, originOf(resource, state.host.catalog?.subagentSkills ?? []));
  const status = rowStatus(row, context);
  const added = provides(resource);
  const removal = removalOf(row);
  const hasFailed = resource.enabled && resource.loadError !== undefined;
  return (
    <div class="hp-dialog">
      <HubModalHeader title={row.title} meta={metaOf(resource, state.listing.folder?.path, home)} onClose={onClose} />
      {resource.description && <p class="hp-dialog-text hb-selectable">{resource.description}</p>}
      {hasFailed ? (
        <div class="hp-failure"><strong><Icon name="exclamationmark.triangle.fill" size={14} />{t("hub.plugins.installed.detail.failed.title")}</strong><code class="hb-selectable">{resource.loadError}</code><p>{t("hub.plugins.installed.detail.failed.hint")}</p></div>
      ) : resource.enabled && status.shadow !== undefined && <HubInlineStatus tone="warning" message={status.shadow} />}
      {added.length > 0 && <><h3>{t("hub.plugins.installed.detail.provides")}</h3><dl>{added.map(([label, names]) => <div key={label}><dt>{label}</dt><dd class="hb-selectable">{names}</dd></div>)}</dl></>}
      <h3>{t("hub.plugins.installed.detail.location")}</h3>
      <div class="hp-location"><code class="hb-selectable">{abbreviated(resource.path, home)}</code>{resource.origin === "package" && <code class="hb-tone-tertiary hb-selectable">{resource.source}</code>}</div>
      <div class="hp-reveal"><HubButton title={t("hub.plugins.installed.action.showInFinder")} icon="folder" role="secondary" onPress={() => model.port.reveal(resource.path)} /></div>
      <h3>{t("hub.plugins.installed.detail.scope")}</h3>
      <p class="hp-dialog-small">{resource.scope === "user" ? t("hub.plugins.installed.detail.scope.user") : t("hub.plugins.installed.detail.scope.folder")}</p>
      {status.messages.map(({ tone, text }) => <HubInlineStatus key={tone + text} tone={tone} message={text} />)}
      <HubFitRow class="hp-dialog-foot hp-resource-foot">
        {canToggle(row) && <label class="hp-enabled" title={t("hub.plugins.installed.toggle.help")}><span>{t("hub.plugins.installed.detail.enabled")}</span><HubSwitch label={t("hub.plugins.installed.toggle.accessibility", row.title)} isOn={resource.enabled} isEnabled={!status.isBusy} onChange={(isOn) => void model.setEnabled(resource, isOn)} /></label>}
        <span class="hp-buttons">
          <HubButton title={t("hub.plugins.detail.done")} role="secondary" onPress={onClose} />
          {status.hasUpdate && <HubButton title={t("hub.plugins.card.update")} role="secondary" isBusy={status.isBusy} onPress={() => { const item = model.item(resource.id); if (item) void model.update(item); }} />}
          {removal === "package" && <HubButton title={t("hub.plugins.card.remove")} role="danger" isEnabled={!status.isBusy} onPress={() => actions.askRemovePackage(resource)} />}
          {removal === "trash" && <HubButton title={t("hub.plugins.installed.action.trash")} role="danger" isEnabled={!status.isBusy} onPress={() => actions.askTrash(resource)} />}
          {hasFailed && <HubButton title={t("hub.plugins.installed.action.reload")} onPress={() => model.reloader.reload()} />}
        </span>
      </HubFitRow>
    </div>
  );
}
