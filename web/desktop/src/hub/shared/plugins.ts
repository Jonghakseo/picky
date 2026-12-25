/** The plugins, for `host.shared`: the Plugins page and the dashboard's cards. client-core has none of it yet, so every request is refused. */
import { signal } from "@preact/signals";
import { createPlugins, type PluginsModel } from "@ui/hub/plugins/model/store";
import type { PluginsPort } from "@ui/hub/plugins/model/types";
import type { Failure } from "@ui/hub/plugins/shared/result";
import type { HubHost } from "../host";

const refused = async (): Promise<{ ok: false; failure: Failure<never> }> => ({ ok: false, failure: { kind: "disconnected" } });

const PORT: PluginsPort = {
  host: signal({ conflicts: [] }), refresh: refused, setActivity: () => {}, ensureSubagentSkills: async () => false,
  runPackage: refused, checkUpdates: refused, inspectConflicts: refused, installBundled: refused, removeBundled: refused, setFeature: refused,
  compareSkill: async () => undefined, openSkill: async () => false, listResources: refused, setResourceEnabled: refused, isFolder: async () => false, moveToTrash: refused,
  projectFolders: async () => [], open: () => {}, reveal: () => {}, keepRecommendation: () => {},
  subagents: { load: refused, setEnabled: refused, save: refused, remove: refused, restore: refused },
};

export function plugins(host: HubHost): PluginsModel {
  const state = signal({ hasPendingChanges: false, isReloading: false, error: null, finished: 0 });
  return createPlugins(PORT, { state, reload: () => {} }, { mainAgentName: () => agentName(host) });
}

const agentName = ({ settings }: HubHost): string => (settings.peek()?.values["mainAgent.displayName"] as string | undefined) || "Picky";
