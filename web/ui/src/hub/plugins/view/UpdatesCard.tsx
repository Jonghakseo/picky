/** What can be updated, from both tabs (`PickyHubPluginUpdatesSection`). */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, Spinner } from "../../components/buttons";
import { HubFitRow } from "../../components/fit";
import { HubBadgePill, HubInlineStatus, HubLoadingRow } from "../../components/states";
import type { SkillComparison } from "@src/host/plugin-catalog-protocol";
import type { PluginsModel } from "../model/store";
import { kindSummary, pending, versionText, type UpdateEntry, type Updates } from "../model/updates";
import { IconTile, LineCard } from "../shared/parts";
import { counted } from "../shared/text";

function EntryAction({ entry: { item, state }, model }: { entry: UpdateEntry; model: PluginsModel }): JSX.Element {
  const update = (): void => void model.update(item);
  switch (state.kind) {
    case "idle": return <HubButton title={t("hub.plugins.card.update")} label={t("hub.plugins.updates.updateItem", item.title)} role="secondary" onPress={update} />;
    case "queued": return <span class="hp-queued">{t("hub.plugins.updates.queued")}</span>;
    case "updating": return <HubButton title={t("hub.plugins.updates.updating")} role="secondary" isBusy onPress={update} />;
    case "updated": return <span class="hp-done"><Icon name="checkmark.circle.fill" size={14} class="hb-tone-success" />{t("hub.plugins.updates.done")}</span>;
    case "failed": return <HubButton title={t("hub.common.retry")} label={t("hub.plugins.updates.retryItem", item.title)} role="secondary" onPress={update} />;
  }
}

const SIGN: Record<NonNullable<SkillComparison["changes"][number]["lines"]>[number]["mark"], string> = { removed: "\u2212", added: "+", same: "", gap: "\u2026" };

/** The edited skill against the one that would replace it. */
export function Comparison({ name, model }: { name: string; model: PluginsModel }): JSX.Element {
  const [comparison, setComparison] = useState<SkillComparison | "loading" | undefined>("loading");
  const [isRefused, setRefused] = useState(false);
  useEffect(() => {
    let isGone = false;
    model.port.compareSkill(name).catch(() => undefined).then((result) => { if (!isGone) setComparison(result); });
    return () => { isGone = true; };
  }, [name]);
  const unavailable = <p class="hp-unavailable">{t("hub.skills.unavailable")}</p>;
  if (comparison === "loading") return <div class="hp-comparison"><Spinner size={16} label={t("hub.plugins.detail.actionInProgress")} /></div>;
  if (!comparison) return <div class="hp-comparison">{unavailable}</div>;
  const { changes, canOpen } = comparison;
  return (
    <div class="hp-comparison">
      <HubFitRow class="hp-comparison-head">
        <span title={t("hub.skills.openHelp")}><HubButton title={t("hub.skills.open")} icon="arrow.up.forward.square" role="secondary" isEnabled={canOpen} onPress={() => void model.port.openSkill(name).then((didOpen) => setRefused(!didOpen))} /></span>
        <span class="hp-legend"><span class="hb-tone-danger">{t("hub.skills.current")}</span><span class="hb-tone-success">{t("hub.skills.new")}</span></span>
      </HubFitRow>
      {isRefused && <HubInlineStatus tone="error" message={t("hub.skills.openFailed")} />}
      <div class="hp-diff" tabIndex={0}>
        {changes.map(({ path, lines }) => (
          <section key={path}>
            {(changes.length > 1 || path !== "SKILL.md") && <h4>{path}</h4>}
            {lines ? lines.map((line, index) => <div key={index} class={`hp-diff-line hp-diff-${line.mark}`}><span>{SIGN[line.mark]}</span><code class="hb-selectable">{line.text}</code></div>) : unavailable}
          </section>
        ))}
      </div>
    </div>
  );
}

function Entry({ entry, model, isOpen, onToggle }: { entry: UpdateEntry; model: PluginsModel; isOpen: boolean; onToggle: () => void }): JSX.Element {
  const { item, state } = entry;
  const { modifiedSkill, title } = item;
  const version = versionText(entry);
  const action = <EntryAction entry={entry} model={model} />;
  const edited = modifiedSkill && <div class="hp-update-text"><strong>{title}</strong><span>{modifiedSkill.fingerprint === null ? t("hub.skills.unverified") : t("hub.skills.modified")}</span></div>;
  return (
    <div class="hp-update" data-update={item.id}>
      {modifiedSkill ? (
        <HubFitRow class="hp-update-row hp-update-edited">
          <div class="hp-update-name"><IconTile icon={item.plugin.icon} size={18} tone="action" />{edited}</div>
          {modifiedSkill.fingerprint !== null && <div class="hp-update-actions"><HubButton title={isOpen ? t("hub.skills.close") : t("hub.skills.compare")} label={isOpen ? t("hub.skills.closeItem", title) : t("hub.skills.compareItem", title)} icon={isOpen ? "chevron.up" : "arrow.left.arrow.right"} role="secondary" onPress={onToggle} />{action}</div>}
        </HubFitRow>
      ) : (
        <div class="hp-update-row">
          <IconTile icon={item.plugin.icon} size={18} tone="action" />
          <div class="hp-update-text"><div><b>{title}</b><HubBadgePill text={item.kind === "skill" ? t("hub.plugins.section.skills") : t("hub.plugins.section.extensions")} /></div>{version && <small>{version}</small>}</div>
          {action}
        </div>
      )}
      {isOpen && modifiedSkill && <Comparison key={modifiedSkill.fingerprint} name={item.id} model={model} />}
      {state.kind === "failed" && <div class="hp-update-error"><HubInlineStatus tone="error" message={state.message} /></div>}
    </div>
  );
}

export function UpdatesCard({ updates, model }: { updates: Updates; model: PluginsModel }): JSX.Element {
  const [open, setOpen] = useState<string>();
  if (updates.phase === "checking") return <HubLoadingRow message={t("hub.plugins.updates.checking")} />;
  if (updates.phase === "allUpdated") return <LineCard><HubInlineStatus tone="success" message={counted("hub.plugins.updates.allUpdated.one", "hub.plugins.updates.allUpdated.other", updates.count)} /></LineCard>;
  const { entries } = updates;
  return (
    <section class="hb-card hp-updates">
      <header class="hp-update-row">
        <IconTile icon="arrow.down" size={18} tone="action" />
        <div class="hp-update-text"><h2>{t("hub.plugins.updates.title", pending(entries).length)}</h2><span>{kindSummary(entries)}</span></div>
        {updates.phase === "updatingAll" ? <HubButton title={t("hub.plugins.updates.updatingAll", updates.done, updates.total)} isBusy onPress={() => undefined} />
          : pending(entries).some(({ item }) => item.allowsBulkUpdate) && <HubButton title={t("hub.plugins.updates.updateAll")} icon="arrow.down" onPress={() => void model.updateAll()} />}
      </header>
      {entries.map((entry) => <Entry key={entry.item.id} entry={entry} model={model} isOpen={open === entry.item.id} onToggle={() => setOpen(open === entry.item.id ? undefined : entry.item.id)} />)}
    </section>
  );
}
