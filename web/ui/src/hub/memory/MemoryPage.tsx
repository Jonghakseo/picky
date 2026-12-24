/** Hub > Memory (`PickyHubMemoryPage`, `PickyHubMemorySection`): automatic cleanup, then what is remembered. */
import type { JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { memo } from "../../memo";
import { HubButton } from "../components/buttons";
import { useHub } from "../components/environment";
import { HubMenuPicker } from "../components/menus";
import { confirm } from "../components/modal";
import { HubColumn, HubEmptyState, HubInlineStatus, HubLoadingRow, HubPageHeader } from "../components/states";
import { SearchField } from "../plugins/shared/parts";
import { counted } from "../plugins/shared/text";
import type { HubPageProps } from "../shell/registry";
import { draftOf, lockSummary, MEMORY_TIERS, memoryGroups, memoryTierTitle, newDraft, scopeOptions, type MemoryEntry, type MemoryGroup } from "./model/presentation";
import type { MemoryModel, MemoryState } from "./model/store";
import { CleanupCard } from "./view/CleanupCard";
import { AppliedDialog, ReviewDialog, RulesDialog } from "./view/CleanupDialogs";
import { DetailDialog, EditorDialog } from "./view/MemoryDialogs";
import { TierBadge } from "./view/parts";

const WIDTH = { memory: 560, review: 640, removal: 420 } as const;

export interface MemoryPageProps extends HubPageProps {
  model: MemoryModel;
}

/** Drawn again only when it changed: a dialog that opens does not pay for a long list. Rows out of sight are not laid out (memory.css). */
const Row = memo(function Row({ entry, onOpen }: { entry: MemoryEntry; onOpen: (entry: MemoryEntry) => void }): JSX.Element {
  const locks = lockSummary(entry);
  return (
    <button type="button" class="hmem-row hb-focus" title={entry.title} aria-label={`${entry.title}, ${memoryTierTitle(entry.tier)}${locks ? `, ${t("hub.memory.locks.accessibility", locks)}` : ""}`} aria-description={t("hub.memory.row.accessibilityHint")} data-memory={entry.memoryId} onClick={() => onOpen(entry)}>
      <span class="hmem-row-text">
        <span class="hmem-row-title"><strong class="hb-cut">{entry.title}</strong><TierBadge tier={entry.tier} /></span>
        <span class="hmem-row-content hb-cut">{entry.content}</span>
        <span class="hmem-row-meta"><span class="hb-cut">{entry.topic}</span>{locks && <span class="hmem-row-locks"><Icon name="lock.fill" size={12} />{locks}</span>}</span>
      </span>
      <Icon name="chevron.right" size={12} />
    </button>
  );
});

function Group({ group: { project, entries }, onOpen }: { group: MemoryGroup; onOpen: (entry: MemoryEntry) => void }): JSX.Element {
  return (
    <section class="hmem-group">
      <header><h2 class="hb-cut">{project?.displayName ?? t("hub.memory.scope.user")}</h2><span>{project ? t("hub.memory.scope.project.caption") : t("hub.memory.scope.user.caption")}</span><small>{counted("hub.memory.count.one", "hub.memory.count.other", entries.length)}</small></header>
      <div class="hb-card hmem-list">{entries.map((entry) => <Row key={entry.memoryId} entry={entry} onOpen={onOpen} />)}</div>
    </section>
  );
}

function Toolbar({ state: { filter, snapshot, isLoading }, model, onAdd }: { state: MemoryState; model: MemoryModel; onAdd: () => void }): JSX.Element {
  return (
    <div class="hmem-toolbar">
      <div><SearchField label={t("hub.memory.search")} value={filter.query} onInput={(query) => model.filter({ query })} /><HubButton title={t("hub.memory.add")} icon="plus" onPress={onAdd} /></div>
      <div>
        <HubMenuPicker label={t("hub.memory.filter.scope")} options={scopeOptions(snapshot)} value={filter.scope} onChange={(scope) => model.filter({ scope })} />
        <HubMenuPicker label={t("hub.memory.filter.tier")} options={[{ value: undefined, title: t("hub.memory.filter.tier.all") }, ...MEMORY_TIERS.map((tier) => ({ value: tier, title: memoryTierTitle(tier) }))]} value={filter.tier} onChange={(tier) => model.filter({ tier })} />
        <span class="hp-space" /><HubButton title={t("hub.stats.refresh")} icon="arrow.clockwise" role="secondary" isBusy={isLoading} onPress={() => void model.refresh()} />
      </div>
    </div>
  );
}

export function MemoryPage({ isActive, model }: MemoryPageProps): JSX.Element {
  const { modals, mainAgentName } = useHub();
  const state = model.state.value;
  const { snapshot, loadError, feedback, filter } = state;
  useEffect(() => { if (isActive) model.open(); }, [isActive]);
  const close = (): void => modals.dismiss();
  const edit = (entry?: MemoryEntry): void => void modals.present({
    width: WIDTH.memory, label: entry ? t("hub.memory.editor.editTitle") : t("hub.memory.editor.addTitle"), content: () => <EditorDialog model={model} original={entry} start={entry ? draftOf(entry) : newDraft(model.state.peek().filter)} onClose={close} />,
  });
  const remove = (entry: MemoryEntry): void => void confirm(modals, { width: WIDTH.removal, title: t("hub.memory.delete.title"), message: t("hub.memory.delete.message", entry.title), confirmTitle: t("hub.memory.delete.action"), onConfirm: () => void model.remove(entry) });
  const open = useRef((entry: MemoryEntry): void => void modals.present({ width: WIDTH.memory, label: entry.title, content: () => <DetailDialog model={model} entry={entry} onClose={close} onEdit={() => edit(entry)} onDelete={() => remove(entry)} /> })).current;
  const groups = snapshot ? memoryGroups(snapshot, filter) : [];
  return (
    <HubColumn>
      <HubPageHeader title={t("hub.nav.memory")} subtitle={t("hub.memory.intro", mainAgentName)} />
      <div class="hmem-page">
        <CleanupCard
          model={model} onShowRules={() => void modals.present({ width: WIDTH.memory, label: t("hub.memory.dreaming.rules.title"), content: () => <RulesDialog model={model} onClose={close} /> })}
          onReview={(proposal) => void modals.present({ width: WIDTH.review, label: t("hub.memory.dreaming.review.title"), content: () => <ReviewDialog model={model} proposal={proposal} onClose={close} /> })}
          onShowApplied={(batch) => void modals.present({ width: WIDTH.review, label: t("hub.memory.dreaming.applied.title"), content: () => <AppliedDialog model={model} batch={batch} onClose={close} /> })}
        />
        <Toolbar state={state} model={model} onAdd={() => edit()} />
        {loadError !== undefined && <HubInlineStatus tone="error" message={t("hub.memory.loadError", loadError)} action={{ title: t("hub.plugins.feedback.retry"), onPress: () => void model.refresh() }} />}
        {snapshot && snapshot.readErrors.length > 0 && <HubInlineStatus tone="warning" message={t("hub.memory.readErrors", snapshot.readErrors.join(", "))} />}
        {feedback && <HubInlineStatus tone={feedback.isError ? "error" : "success"} message={feedback.text} />}
        {!snapshot ? loadError === undefined && <HubLoadingRow message={t("hub.memory.loading")} />
          : snapshot.entries.length === 0 ? <HubEmptyState icon="brain" title={t("hub.memory.empty.title")} message={t("hub.memory.empty.message")} action={{ title: t("hub.memory.add"), icon: "plus", onPress: () => edit() }} />
            : groups.length === 0 ? <HubEmptyState icon="magnifyingglass" title={t("hub.memory.noResults.title")} message={t("hub.memory.noResults.message")} action={{ title: t("hub.plugins.empty.clear"), onPress: model.clearFilters }} />
              : <>{groups.map((group) => <Group key={group.id} group={group} onOpen={open} />)}<p class="hp-small hb-tone-tertiary">{t("hub.memory.agentNote")}</p></>}
      </div>
    </HubColumn>
  );
}
