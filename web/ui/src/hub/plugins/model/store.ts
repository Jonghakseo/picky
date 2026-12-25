/**
 * The Plugins page's model: `PickyHubPluginCatalogViewModel` with the two lists under it (`PickyCuratedPluginsViewModel`,
 * `PickyHubInstalledResourcesViewModel`). It outlives the page's drawing and its dialogs, and asks for everything through the port.
 */
import { computed, effect, signal, type ReadonlySignal } from "@preact/signals";
import { hubTokens } from "../../../desktop/tokens/hub";
import { t } from "../../../i18n";
import { addPluginStrings } from "../strings";
import { DONE, failureText, settled, type Result } from "../shared/result";
import type { CategoryId, ResourceKind } from "./catalog";
import { packageFailureText } from "./failure";
import { displayName } from "./installed";
import { isFeature, recommendedCategories, type PluginItem } from "./item";
import { isNoticeBusy, notices, type RecommendationNotice } from "./recommendation";
import type { PluginReloader } from "./reload";
import { externalItem, pluginItems, type PluginsState } from "./state";
import { createSubagents, type SubagentsModel } from "./subagents";
import type { PackageOperation, PackageResult, PluginResource, PluginsOptions, PluginsPort } from "./types";

export interface PluginsModel {
  state: ReadonlySignal<PluginsState>;
  items: ReadonlySignal<PluginItem[]>;
  subagents: SubagentsModel;
  reloader: PluginReloader;
  port: PluginsPort;
  home?: string;
  item(id: string): PluginItem | undefined;
  /** The page was opened. */
  refresh(): Promise<void>;
  refreshList(): Promise<void>;
  selectKind(kind: ResourceKind): void;
  selectCategory(category: CategoryId | undefined): void;
  search(query: string): void;
  clearFilters(): void;
  toggleGroup(id: string): void;
  openGroup(id: string): void;
  selectFolder(path: string): Promise<void>;
  install(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** `reviewed` is the item as the user saw it. */
  update(reviewed: PluginItem): Promise<void>;
  updateAll(): Promise<void>;
  setUp(id: string): Promise<void>;
  removeDuplicates(id: string): Promise<void>;
  canRetry(): boolean;
  retry(): void;
  installReplacement(recommendation: string): void;
  /** Asks again whether it may: the dialog was open for a while. */
  removeReplaced(recommendation: string): void;
  keepUsing(recommendation: string): void;
  removePackage(resource: PluginResource): Promise<void>;
  setEnabled(resource: PluginResource, isOn: boolean): Promise<void>;
  moveToTrash(resource: PluginResource): Promise<void>;
}

const without = <Value>(record: Readonly<Record<string, Value>>, key: string): Record<string, Value> => {
  const { [key]: _, ...rest } = record;
  return rest;
};

interface Change {
  id: string;
  title: string;
  /** Catalog key of the line that says it worked. */
  success: string;
  progress?: string;
  retry?: () => void;
  run: () => Promise<{ ok: true } | { ok: false; text: string }>;
}

export function createPlugins(port: PluginsPort, reloader: PluginReloader, options: PluginsOptions = {}): PluginsModel {
  // The Host names texts by key, which the builds cannot see in the code.
  addPluginStrings();
  const { mainAgentName = () => "Picky", now = Date.now } = options;
  const state = signal<PluginsState>({
    host: port.host.peek(), mainAgentName: mainAgentName(), isCheckingUpdates: false, hasCheckedUpdates: false, listing: { resources: [] }, isListing: false, hasListed: false,
    folders: [], pending: {}, leaving: [], busyResources: [], errors: {}, successes: {}, resourceErrors: {}, updated: [], kind: "extension", query: "", collapsed: new Set(),
  });
  const set = (part: Partial<PluginsState>): void => { state.value = { ...state.peek(), ...part }; };
  effect(() => { const name = mainAgentName(); if (name !== state.peek().mainAgentName) set({ mainAgentName: name }); });
  effect(() => { const host = port.host.value; if (host !== state.peek().host) set({ host }); });
  const items = computed(() => pluginItems(state.value));
  let told = "";
  effect(() => {
    const { pending, leaving, errors, successes, host } = state.value;
    const isKnown = (id: string): boolean => host.states?.plugins.some((own) => own.id === id) === true;
    const activity = { busy: [...Object.keys(pending), ...(host.states?.plugins ?? []).filter(({ installedSource }) => installedSource !== undefined && leaving.includes(installedSource)).map(({ id }) => id)].filter(isKnown), failed: Object.keys(errors).filter(isKnown), succeeded: Object.keys(successes).filter(isKnown) };
    const text = JSON.stringify(activity);
    if (text === told || (told === "" && [activity.busy, activity.failed, activity.succeeded].every(({ length }) => length === 0))) return;
    told = text;
    port.setActivity(activity);
  });
  const find = (id: string): PluginItem | undefined => items.peek().find((item) => item.id === id);
  const subagents = createSubagents(port.subagents);
  const retries = new Map<string, () => void>();
  let checkedAt: number | undefined;
  let listing = 0;

  const refreshList = async (): Promise<void> => {
    const turn = ++listing;
    set({ isListing: true });
    const result = await settled(port.listResources(state.peek().folder));
    // A later refresh owns the list.
    if (turn !== listing) return;
    if (result.ok) set({ isListing: false, hasListed: true, listError: undefined, listing: result.value });
    else set({ isListing: false, hasListed: true, listError: result.failure.kind === "timedOut" || result.failure.kind === "disconnected" ? failureText(result.failure) : t("hub.plugins.installed.error.load") });
  };
  // Conversations have the change now: the load results may be others.
  let seen = 0;
  effect(() => {
    const { finished } = reloader.state.value;
    if (finished === seen) return;
    seen = finished;
    if (state.peek().hasListed) void refreshList();
  });

  const checkUpdates = async (): Promise<void> => {
    if (state.peek().isCheckingUpdates || (checkedAt !== undefined && now() - checkedAt < hubTokens.curatedPlugins.updateCheckFreshness)) return;
    set({ isCheckingUpdates: true });
    const result = await settled(port.checkUpdates());
    if (result.ok) checkedAt = now();
    set({ isCheckingUpdates: false, ...(result.ok ? { hasCheckedUpdates: true } : {}) });
  };
  const inspectConflicts = async (): Promise<void> => void (await settled(port.inspectConflicts()));
  const noticeOf = (id: string): RecommendationNotice | undefined => notices(state.peek().host, items.peek()).find(({ recommendation }) => recommendation.id === id);

  /** Runs one change of a plugin and keeps its result with that plugin. False when it was busy already. */
  const change = async ({ id, title, success, progress, retry, run }: Change): Promise<boolean> => {
    if (id in state.peek().pending) return false;
    retries.delete(id);
    set({ pending: { ...state.peek().pending, [id]: { progress } }, errors: without(state.peek().errors, id), successes: without(state.peek().successes, id), feedback: undefined });
    let result: Awaited<ReturnType<Change["run"]>>;
    try {
      result = await run();
    } catch (cause) {
      result = { ok: false, text: cause instanceof Error ? cause.message : String(cause) };
    }
    const { pending, errors, successes, updated } = state.peek();
    if (result.ok) {
      const text = t(success, title);
      set({ pending: without(pending, id), successes: { ...successes, [id]: text }, feedback: { text, isError: false, plugin: id }, ...(success === "hub.plugins.feedback.updated" && !updated.includes(id) ? { updated: [...updated, id] } : {}) });
    } else {
      // Pressing again on an edited skill would skip its comparison.
      if (retry && !find(id)?.modifiedSkill) retries.set(id, retry);
      set({ pending: without(pending, id), errors: { ...errors, [id]: result.text }, feedback: { text: t("hub.plugins.feedback.failed", title, result.text), isError: true, plugin: id } });
    }
    return true;
  };

  const runPackage = async (operation: PackageOperation, source: string): Promise<{ ok: true } | { ok: false; text: string }> => {
    const result = (await settled(port.runPackage(operation, source) as Promise<Result>)) as PackageResult;
    return result.ok ? { ok: true } : { ok: false, text: packageFailureText(operation, result) };
  };
  const curated = async (item: PluginItem, operation: PackageOperation, success: string, again: () => void, progress?: string): Promise<void> => {
    const { source, checksDuplicates } = item.plugin;
    // A removal names the source as Pi's settings have it, with its version.
    const target = operation === "remove" ? (item.installedSource ?? source) : source;
    if (await change({ id: item.id, title: item.title, success, progress, retry: again, run: () => runPackage(operation, target) }) && checksDuplicates) void inspectConflicts();
  };
  const bundled = async (item: PluginItem, success: string, again: () => void, run: () => Promise<Result>): Promise<void> => {
    await change({
      id: item.id, title: item.title, success, retry: again,
      run: async () => {
        const result = await settled(run());
        return result.ok ? result : { ok: false, text: failureText(result.failure) };
      },
    });
  };

  const model: PluginsModel = {
    state, items, subagents, reloader, port, get home() { return options.home; }, item: (id) => items.value.find((item) => item.id === id), refreshList,

    async refresh() {
      if (!state.peek().bulk) set({ updated: [] });
      void port.ensureSubagentSkills().then((changed) => { if (changed && state.peek().hasListed) void refreshList(); }, () => undefined);
      void subagents.load();
      void checkUpdates();
      void inspectConflicts();
      await Promise.all([settled(port.refresh()), port.projectFolders().then((folders) => {
        const { folder } = state.peek();
        set({ folders, folder: folder !== undefined && folders.includes(folder) ? folder : folders[0] });
      })]);
      await refreshList();
    },

    // What the user looks at.
    selectKind(kind) {
      const { category } = state.peek();
      set({ kind, category: category && recommendedCategories(items.peek(), kind, state.peek().host.catalog?.categories ?? []).some(({ id }) => id === category) ? category : undefined });
    },
    selectCategory: (category) => set({ category }),
    search: (query) => set({ query }),
    clearFilters: () => set({ query: "", category: undefined }),
    toggleGroup(id) {
      const collapsed = new Set(state.peek().collapsed);
      if (!collapsed.delete(id)) collapsed.add(id);
      set({ collapsed });
    },
    openGroup: (id) => set({ collapsed: new Set([...state.peek().collapsed].filter((other) => other !== id)) }),
    async selectFolder(path) {
      if (state.peek().folder === path) return;
      const { folder: _, ...own } = state.peek().listing;
      set({ folder: path, listing: own });
      await refreshList();
    },

    // Plugins of the catalog.
    async install(id) {
      const item = find(id);
      if (!item || !item.canInstall) return;
      const again = (): void => void model.install(id);
      if (item.bundled) return bundled(item, "hub.plugins.feedback.installed", again, () => (isFeature(item) ? port.setFeature(item.plugin.setting!, true) : port.installBundled(id, { updateOnly: false })));
      const replaced = item.replacedSources;
      if (replaced.length === 0) return curated(item, "install", "hub.plugins.feedback.installed", again);
      // The daemon refuses to install beside what it replaces, so that goes first; if it does not, nothing is installed.
      set({ leaving: replaced });
      await change({
        id, title: item.title, success: "hub.plugins.feedback.replaced", retry: again,
        run: async () => {
          for (const source of replaced) {
            const removal = await runPackage("remove", source);
            if (!removal.ok) return removal;
          }
          set({ leaving: [] });
          return runPackage("install", item.plugin.source);
        },
      });
      set({ leaving: [] });
      void inspectConflicts();
    },
    async remove(id) {
      const item = find(id);
      if (!item || !item.canRemove) return;
      const again = (): void => void model.remove(id);
      if (item.bundled) return bundled(item, "hub.plugins.feedback.removed", again, () => (isFeature(item) ? port.setFeature(item.plugin.setting!, false) : port.removeBundled(id)));
      await curated(item, "remove", "hub.plugins.feedback.removed", again);
    },
    async update(reviewed) {
      const item = find(reviewed.id);
      if (!item?.hasUpdate) return;
      const again = (): void => { const current = find(item.id); if (current) void model.update(current); };
      const success = "hub.plugins.feedback.updated";
      if (item.externalResource !== undefined) {
        await change({ id: item.id, title: item.title, success, retry: again, run: () => runPackage("update", item.plugin.source) });
        return refreshList();
      }
      if (!item.bundled) return curated(item, "update", success, again);
      const { modifiedSkill } = item;
      // Another edit than the one that was compared, or one that cannot be read, is never replaced.
      if (modifiedSkill?.fingerprint !== reviewed.modifiedSkill?.fingerprint || modifiedSkill?.fingerprint === null) return;
      await bundled(item, success, again, () => port.installBundled(item.id, { updateOnly: true, ...(modifiedSkill ? { reviewed: modifiedSkill.fingerprint! } : {}) }));
    },
    async updateAll() {
      if (state.peek().bulk) return;
      const ids = items.peek().filter((item) => item.allowsBulkUpdate && !item.isBusy).map(({ id }) => id);
      if (ids.length === 0) return;
      // One at a time: the daemon would queue them anyway. A failure keeps its row and does not stop the rest.
      for (const [done, id] of ids.entries()) {
        set({ bulk: { waiting: ids.slice(done + 1), done, total: ids.length } });
        const item = find(id);
        if (item?.allowsBulkUpdate) await model.update(item);
      }
      set({ bulk: undefined });
    },
    async setUp(id) {
      const item = find(id);
      if (item && !item.bundled) await curated(item, "setup", "hub.plugins.feedback.setup", () => void model.setUp(id), t("hub.plugins.feedback.settingUp"));
    },
    async removeDuplicates(id) {
      const item = find(id);
      if (!item || !item.canRemoveDuplicates) return;
      await change({
        id, title: item.title, success: "hub.plugins.feedback.duplicatesRemoved", retry: () => void model.removeDuplicates(id),
        run: async () => {
          const [failures, left, handled] = [[] as string[], new Set<string>(), new Set<string>()];
          for (const { removal, ownerPath } of item.conflicts) {
            const target = removal?.kind === "package" ? removal.source : removal?.kind === "trash" ? removal.path : undefined;
            if (target === undefined) left.add(ownerPath);
            else if (!handled.has(target)) {
              handled.add(target);
              const result = removal!.kind === "package" ? await runPackage("remove", target) : await settled(port.moveToTrash(target)).then((moved) => (moved.ok ? moved : { ok: false as const, text: failureText(moved.failure) }));
              if (!result.ok) failures.push(`${target}: ${result.text}`);
            }
          }
          if (left.size > 0) failures.push(t("hub.plugins.duplicate.manualRemaining", [...left].sort().join("\n")));
          return failures.length === 0 ? DONE : { ok: false, text: failures.join("\n") };
        },
      });
      void inspectConflicts();
    },
    canRetry: () => { const { feedback } = state.value; return feedback?.isError === true && feedback.plugin !== undefined && retries.has(feedback.plugin); },
    retry: () => { const { feedback } = state.peek(); if (feedback?.isError && feedback.plugin !== undefined) retries.get(feedback.plugin)?.(); },

    // Advice.
    installReplacement(id) {
      const notice = noticeOf(id);
      if (notice?.replacement && notice.canInstallReplacement) void model.install(notice.replacement.id);
    },
    removeReplaced(id) {
      const notice = noticeOf(id);
      if (notice && notice.canRemoveCurrent) void model.remove(notice.current.id);
    },
    keepUsing(id) {
      const notice = noticeOf(id);
      if (!notice || isNoticeBusy(notice)) return;
      port.keepRecommendation(id);
    },

    // Everything else Pi loads.
    async removePackage(resource) {
      if (resource.removal !== "package") return;
      const { id, title } = externalItem(state.peek(), resource);
      await change({ id, title, success: "hub.plugins.feedback.removed", retry: () => void model.removePackage(resource), run: () => runPackage("remove", resource.source) });
      await refreshList();
    },
    async setEnabled(resource, isOn) {
      const { id, kind, scope, enabled } = resource;
      if (scope !== "user" || enabled === isOn || state.peek().busyResources.includes(id)) return;
      set({ busyResources: [...state.peek().busyResources, id], resourceErrors: without(state.peek().resourceErrors, id), feedback: undefined });
      const result = await settled(port.setResourceEnabled(kind, id, isOn));
      const { busyResources, listing: known, resourceErrors } = state.peek();
      const text = result.ok ? undefined : result.failure.kind === "timedOut" || result.failure.kind === "disconnected" ? failureText(result.failure)
        : result.failure.kind === "rejected" && result.failure.code === "notFound" ? t("hub.plugins.installed.error.notFound") : t("hub.plugins.installed.error.toggle");
      set({
        busyResources: busyResources.filter((other) => other !== id),
        ...(text === undefined ? { listing: { ...known, resources: known.resources.map((other) => (other.id === id ? { ...other, enabled: isOn } : other)) } } : { resourceErrors: { ...resourceErrors, [id]: text } }),
      });
      await refreshList();
    },
    async moveToTrash(resource) {
      const { id, removal, trashPath } = resource;
      if (removal !== "trash" || trashPath === undefined || state.peek().busyResources.includes(id)) return;
      set({ busyResources: [...state.peek().busyResources, id], resourceErrors: without(state.peek().resourceErrors, id), feedback: undefined });
      const result = await settled(port.moveToTrash(trashPath));
      const { busyResources, listing: known, resourceErrors } = state.peek();
      set({
        busyResources: busyResources.filter((other) => other !== id),
        ...(result.ok ? { listing: { ...known, resources: known.resources.filter((other) => other.id !== id) }, feedback: { text: t("hub.plugins.installed.feedback.trashed", displayName(resource)), isError: false } } : { resourceErrors: { ...resourceErrors, [id]: t("hub.plugins.installed.error.trash") } }),
      });
      await refreshList();
    },
  };
  return model;
}
