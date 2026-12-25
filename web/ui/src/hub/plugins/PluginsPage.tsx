/** Hub > Plugins (`PickyHubPluginsPage`): on each tab what Picky recommends, what is installed, and what one project folder adds. */
import type { JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { t } from "../../i18n";
import { useHub } from "../components/environment";
import { confirm } from "../components/modal";
import { HubColumn, HubEmptyState, HubInlineStatus, HubPageHeader } from "../components/states";
import { HubChip, HubChips } from "../components/toggles";
import type { HubPageProps } from "../shell/registry";
import { displayName, firstProblem, folderGroups, installedGroups, itemOf, problemCount, type InstalledGroup } from "./model/installed";
import { recommendedCards, recommendedCategories, type PluginItem } from "./model/item";
import { notices } from "./model/recommendation";
import { reloadProblem } from "./model/reload";
import type { Feedback, PluginsState } from "./model/state";
import type { PluginsModel } from "./model/store";
import type { PluginResource } from "./model/types";
import { updatesCard } from "./model/updates";
import { CardGrid, CountHeading, LineCard, SearchField } from "./shared/parts";
import { abbreviated, counted, countText, lastComponent } from "./shared/text";
import type { PageActions } from "./view/context";
import { FolderList, InstalledList } from "./view/InstalledList";
import { NoticeCard } from "./view/NoticeCard";
import { PluginCard } from "./view/PluginCard";
import { PluginDialog } from "./view/PluginDialog";
import { ResourceDialog } from "./view/ResourceDialog";
import { RolesDialog } from "./view/RolesDialog";
import { UpdatesCard } from "./view/UpdatesCard";

const WIDTH = { detail: 540, removal: 390, package: 420, roles: 560 } as const;

export interface PluginsPageProps extends HubPageProps {
  /** Its state and what can be done; it lives as long as the window, like the navigator. */
  model: PluginsModel;
}

/** Pi removes everything a package brings, so the question says what else goes. */
export function packageRemovalText(resource: PluginResource, resources: readonly PluginResource[]): string {
  const other = resources.find(({ origin, source, kind }) => origin === "package" && source === resource.source && kind !== resource.kind);
  const also = !other ? undefined : other.kind === "skill" ? counted("hub.plugins.installed.remove.alsoSkills.one", "hub.plugins.installed.remove.alsoSkills.other", Math.max(other.skills.length, 1)) : t("hub.plugins.installed.remove.alsoExtensions");
  return [t("hub.plugins.installed.remove.message", resource.source), also].filter(Boolean).join("\n");
}

function usePageActions({ model, navigator }: Pick<PluginsPageProps, "model" | "navigator">): PageActions {
  const { modals } = useHub();
  const close = (): void => modals.dismiss();
  const askRemoval = (item: PluginItem, onConfirm: () => void): void => void confirm(modals, { width: WIDTH.removal, title: t("hub.plugins.remove.confirm.title"), message: t("hub.plugins.remove.confirm.message", item.title), confirmTitle: t("hub.plugins.card.remove"), onConfirm });
  return {
    model, modals, navigator,
    showPlugin: (item) => void modals.present({ width: WIDTH.detail, label: item.title, content: () => <PluginDialog opened={item} model={model} onClose={close} /> }),
    askRemove: (item) => askRemoval(item, () => void model.remove(item.id)),
    askRemoveReplaced: ({ current, recommendation }) => askRemoval(current, () => model.removeReplaced(recommendation.id)),
    showResource(resource) { modals.present({ width: WIDTH.detail, label: displayName(resource), content: () => <ResourceDialog opened={resource} actions={this} onClose={close} /> }); },
    askRemovePackage: (resource) => void confirm(modals, { width: WIDTH.package, title: t("hub.plugins.installed.remove.title", displayName(resource)), message: packageRemovalText(resource, model.state.peek().listing.resources), confirmTitle: t("hub.plugins.card.remove"), onConfirm: () => void model.removePackage(resource) }),
    askTrash: (resource) => void model.port.isFolder(resource.trashPath!).then((isFolder) => {
      const [name, path] = [lastComponent(resource.trashPath!), abbreviated(resource.trashPath!, model.home)];
      confirm(modals, {
        width: WIDTH.package, title: isFolder ? t("hub.plugins.installed.trash.title.folder", name) : t("hub.plugins.installed.trash.title.file", name),
        message: resource.kind === "skill" ? t("hub.plugins.installed.trash.message.skill", path) : t("hub.plugins.installed.trash.message.extension", path), confirmTitle: t("hub.plugins.installed.action.trash"), onConfirm: () => void model.moveToTrash(resource),
      });
    }),
    showRoles: () => void modals.present({
      width: WIDTH.roles, label: t("hub.subagents.dialog.title"),
      // Settings are another page, so the dialog goes first.
      content: () => <RolesDialog model={model.subagents} onClose={close} onOpenModels={() => { close(); navigator.send({ type: "showSettings", leaf: "taskModels" }); }} />,
    }),
    showSchedule: () => navigator.send({ type: "select", page: "calendar" }),
  };
}

/** Whether a card or a row on the page says it already. */
export function isShownBy({ plugin, isError }: Feedback, visible: readonly PluginItem[]): boolean {
  return visible.some((item) => item.id === plugin && item.progress === undefined && (isError ? item.error : item.success) !== undefined);
}

function FeedbackLine({ model, state, visible }: { model: PluginsModel; state: PluginsState; visible: readonly PluginItem[] }): JSX.Element | null {
  const { feedback } = state;
  if (!feedback || isShownBy(feedback, visible)) return null;
  return <div class="hp-block"><HubInlineStatus tone={feedback.isError ? "error" : "success"} message={feedback.text} {...(model.canRetry() ? { action: { title: t("hub.plugins.feedback.retry"), onPress: model.retry } } : {})} /></div>;
}

function Recommended({ cards, items, state, actions }: { cards: readonly PluginItem[]; items: readonly PluginItem[]; state: PluginsState; actions: PageActions }): JSX.Element {
  const { model } = actions;
  const isSkills = state.kind === "skill";
  const categories = recommendedCategories(items, state.kind, state.host.catalog?.categories ?? []);
  return (
    <section class="hp-section hp-recommended">
      <CountHeading title={isSkills ? t("hub.plugins.recommended.skills") : t("hub.plugins.recommended.extensions")} {...(cards.length > 0 ? { count: countText(cards.length) } : {})} />
      {cards.length === 0 ? <LineCard><HubInlineStatus tone="success" message={isSkills ? t("hub.plugins.recommended.allInstalled.skills") : t("hub.plugins.recommended.allInstalled.extensions")} /></LineCard> : (
        <>
          {categories.length > 1 && (
            <HubChips label={t("hub.plugins.category.label")}>
              <HubChip title={t("hub.plugins.category.all")} isSelected={state.category === undefined} onPress={() => model.selectCategory(undefined)} />
              {categories.map((category) => <HubChip key={category.id} title={t(category.title)} isSelected={state.category === category.id} onPress={() => model.selectCategory(category.id)} />)}
            </HubChips>
          )}
          <CardGrid>{cards.map((item) => <PluginCard key={item.id} item={item} actions={actions} />)}</CardGrid>
        </>
      )}
    </section>
  );
}

function Problems({ state, groups, model }: { state: PluginsState; groups: readonly InstalledGroup[]; model: PluginsModel }): JSX.Element | null {
  const count = problemCount(state.kind, state.listing.resources);
  if (count === 0) return null;
  const isSkills = state.kind === "skill";
  const show = (): void => {
    const problem = firstProblem(groups);
    if (!problem) return;
    model.openGroup(problem.group);
    // The row is drawn once its group is open.
    requestAnimationFrame(() => document.getElementById(`installed-row:${problem.row}`)?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
  };
  const message = isSkills ? counted("hub.plugins.installed.problem.shadowed.one", "hub.plugins.installed.problem.shadowed.other", count) : counted("hub.plugins.installed.problem.failed.one", "hub.plugins.installed.problem.failed.other", count);
  return <div class="hp-block"><LineCard><HubInlineStatus tone={isSkills ? "warning" : "error"} message={message} action={{ title: t("hub.plugins.installed.problem.show"), onPress: show }} /></LineCard></div>;
}

/** Ctrl+F, or Command+F, unless a dialog is up. */
function useFind(isActive: boolean, focus: () => void): void {
  const { modals } = useHub();
  useEffect(() => {
    if (!isActive) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== "f" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || modals.presentation.peek()) return;
      event.preventDefault();
      focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isActive]);
}

export function PluginsPage({ isActive, navigator, model }: PluginsPageProps): JSX.Element {
  const actions = usePageActions({ model, navigator });
  const search = useRef<HTMLInputElement>(null);
  const focusSearch = (): void => search.current?.focus();
  useFind(isActive, focusSearch);
  useEffect(() => { if (isActive) void model.refresh(); }, [isActive]);
  const state = model.state.value;
  const items = model.items.value;
  const { kind, category, query, listing } = state;
  // The last plugin of a category was installed: its chip is gone, and so is the filter.
  const hasCategory = category === undefined || recommendedCategories(items, kind, state.host.catalog?.categories ?? []).some(({ id }) => id === category);
  useEffect(() => { if (!hasCategory) model.selectCategory(undefined); }, [hasCategory]);

  const isSearching = query.trim() !== "";
  const cards = recommendedCards(items, { kind, query, ...(category ? { category } : {}) });
  const installed = { kind, items, resources: listing.resources, agentDir: listing.agentDir, subagents: model.subagents.view.value.state, subagentSkills: state.host.catalog?.subagentSkills ?? [] };
  const groups = installedGroups({ ...installed, query });
  const total = installedGroups({ ...installed, query: "" }).reduce((sum, { rows }) => sum + rows.length, 0);
  const folder = folderGroups(kind, listing.folder, query, model.home);
  const updates = updatesCard({ items, updated: state.updated, isFirstCheck: state.isCheckingUpdates && !state.hasCheckedUpdates, ...(state.bulk ? { bulk: state.bulk } : {}) });
  const advice = notices(state.host, items).filter(({ isKept }) => !isKept);
  const problem = reloadProblem(model.reloader.state.value);
  const visible = [...cards, ...groups.filter(({ id }) => isSearching || !state.collapsed.has(id)).flatMap(({ rows }) => rows.flatMap((row) => itemOf(row) ?? []))];
  return (
    <HubColumn>
      <HubPageHeader title={t("hub.nav.plugins")} subtitle={t("hub.page.plugins.subtitle")} />
      {problem !== undefined && <div class="hp-apply"><HubInlineStatus tone="error" message={t("hub.plugins.apply.failed", problem)} action={{ title: t("hub.plugins.reload.retry"), onPress: model.reloader.reload }} /></div>}
      {advice.length > 0 && <div class="hp-block hp-notices">{advice.map((notice) => <NoticeCard key={notice.recommendation.id} notice={notice} actions={actions} />)}</div>}
      {updates && <div class="hp-block"><UpdatesCard updates={updates} model={model} /></div>}
      <div class="hp-tabs"><HubChips><HubChip title={t("hub.plugins.section.extensions")} isSelected={kind === "extension"} onPress={() => model.selectKind("extension")} /><HubChip title={t("hub.plugins.section.skills")} isSelected={kind === "skill"} onPress={() => model.selectKind("skill")} /></HubChips></div>
      <div class="hp-block"><SearchField label={kind === "skill" ? t("hub.plugins.search.skills") : t("hub.plugins.search.extensions")} value={query} inputRef={search} onInput={model.search} /></div>
      <Problems state={state} groups={groups} model={model} />
      <FeedbackLine model={model} state={state} visible={visible} />
      {(cards.length > 0 || !isSearching) && <Recommended cards={cards} items={items} state={state} actions={actions} />}
      {(groups.length > 0 || !isSearching) && <InstalledList groups={groups} total={total} state={state} actions={actions} />}
      {state.folders.length > 0 && (folder.length > 0 || !isSearching) && <FolderList groups={folder} state={state} actions={actions} />}
      {isSearching && cards.length === 0 && groups.length === 0 && folder.length === 0 && (
        <HubEmptyState icon="magnifyingglass" title={t("hub.plugins.empty.title")} message={t("hub.plugins.empty.message")} action={{ title: t("hub.plugins.empty.clear"), icon: "xmark.circle", onPress: () => { model.clearFilters(); focusSearch(); } }} />
      )}
    </HubColumn>
  );
}
