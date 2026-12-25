/** The plugins, for `host.shared`: the Plugins page and the dashboard's cards draw one model. */
import { computed } from "@preact/signals";
import type { PluginHost } from "@ui/hub/plugins/model/catalog";
import type { ReloadState } from "@ui/hub/plugins/model/reload";
import { createPlugins, type PluginsModel } from "@ui/hub/plugins/model/store";
import type { RoleErrorCode } from "@ui/hub/plugins/model/subagents";
import type { PackageErrorCode, PackageResult, PluginsPort, ResourceErrorCode } from "@ui/hub/plugins/model/types";
import { DONE } from "@ui/hub/plugins/shared/result";
import type { HubHost } from "../host";
import { topicSignal } from "../../page/source";
import { ask, done, refusal, tell } from "./result";

const NOTHING: PluginHost = { conflicts: [] };
const AT_REST: ReloadState = { hasPendingChanges: false, isReloading: false, error: null, finished: 0 };

export function plugins(host: HubHost): PluginsModel {
  const { source, settings } = host;
  const { value: topic } = topicSignal(source, "plugins");
  const given = computed((): PluginHost => {
    const state = topic.value;
    if (!state) return NOTHING;
    const { catalog, states, updates, conflicts } = state;
    return { conflicts, ...(catalog ? { catalog } : {}), ...(states ? { states } : {}), ...(updates ? { updates } : {}) };
  });
  const port: PluginsPort = {
    host: given,
    refresh: () => done(host, "plugins.refresh", {}),
    setActivity: (activity) => void source.command("plugins.setActivity", activity),
    async ensureSubagentSkills() {
      const result = await ask(host, "plugins.ensureSubagentSkills", {});
      return result.ok && result.value.isChanged;
    },
    async runPackage(operation, packageSource): Promise<PackageResult> {
      const outcome = await source.command("plugins.runPackage", { operation, source: packageSource });
      if (!outcome.ok) return refusal<PackageErrorCode>(outcome.error);
      const { value } = outcome;
      if (value.ok) return DONE;
      return { ok: false, changed: value.isChanged, failure: { kind: "rejected", detail: value.message, ...(value.errorCode === undefined ? {} : { code: value.errorCode as PackageErrorCode }) } };
    },
    checkUpdates: () => done(host, "plugins.checkUpdates", {}),
    inspectConflicts: () => done(host, "plugins.inspectConflicts", {}),
    installBundled: (name, options) => done(host, "plugins.installBundled", { name, ...options }),
    removeBundled: (name) => done(host, "plugins.removeBundled", { name }),
    async setFeature(setting, isOn) {
      const changed = await done(host, "settings.change", { changes: [{ path: [setting], value: isOn }] });
      return changed.ok ? await done(host, "plugins.refresh", {}) : changed;
    },
    async compareSkill(name) {
      const result = await ask(host, "plugins.compareSkill", { name });
      return result.ok ? result.value.comparison : undefined;
    },
    openSkill: async (name) => (await ask(host, "plugins.openSkill", { name })).ok,
    listResources: (folder) => ask(host, "plugins.listResources", folder === undefined ? {} : { folder }),
    setResourceEnabled: (kind, id, enabled) => done<"plugins.setResourceEnabled", ResourceErrorCode>(host, "plugins.setResourceEnabled", { kind, id, enabled }),
    async isFolder(path) {
      const result = await ask(host, "plugins.isFolder", { path });
      return result.ok && result.value.isFolder;
    },
    moveToTrash: (path) => done(host, "plugins.trash", { path }),
    async projectFolders() {
      const result = await ask(host, "plugins.projectFolders", {});
      return result.ok ? result.value.folders : [];
    },
    open: (path) => void tell(host, "plugins.openFolder", { path }),
    reveal: (path) => void tell(host, "plugins.reveal", { path }),
    keepRecommendation: (recommendationId) => void tell(host, "plugins.keepRecommendation", { recommendationId }),
    subagents: {
      load: () => ask<"subagents.read", RoleErrorCode>(host, "subagents.read", {}),
      setEnabled: (enabled) => ask<"subagents.setEnabled", RoleErrorCode>(host, "subagents.setEnabled", { enabled }),
      save: (role) => ask<"subagents.saveRole", RoleErrorCode>(host, "subagents.saveRole", role),
      remove: (name) => ask<"subagents.deleteRole", RoleErrorCode>(host, "subagents.deleteRole", { name }),
      restore: (name) => ask<"subagents.restoreRole", RoleErrorCode>(host, "subagents.restoreRole", { name }),
    },
  };
  const reload = computed(() => topic.value?.reload ?? AT_REST);
  return createPlugins(port, { state: reload, reload: () => void source.command("plugins.reload", {}) }, {
    get home() { return topic.value?.home; },
    mainAgentName: () => (settings.value?.values["mainAgent.displayName"] as string | undefined) || "Picky",
  });
}
