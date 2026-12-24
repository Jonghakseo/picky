import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LogField } from "../local-log.js";
import { PluginCatalogService } from "./plugin-catalog-service.js";
import { PluginCatalogStore } from "./plugin-catalog-store.js";
import { BundledPlugins } from "./plugins/bundled-plugins.js";

/**
 * The folder with `pi-skills` and `pi-extensions`: beside `agentd` in the app's resources, and in the repository for a source run. Both are
 * three folders above this module (`agentd/dist/host`, `agentd/src/host`).
 */
export const bundledResourcesDir = (): string => path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export interface HostPluginCatalogInput {
  env: NodeJS.ProcessEnv;
  appSupportDir: string;
  /** The Host's build, or nothing for a source run, which never updates skills by itself. */
  build?: string;
  /** No Mac app runs beside this Host, so this Host keeps the bundled skills up to date. */
  maintainsSkills: boolean;
  readCoreSettings: () => Promise<Record<string, unknown> | undefined>;
  readFolders: () => { pinned: readonly string[]; recent: readonly string[] };
  resourcesDir?: string;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

/** `ready` settles once the stored choices are loaded; skills are looked after behind it, without holding a client up. */
export function createHostPluginCatalog(input: HostPluginCatalogInput): { service: PluginCatalogService; ready: Promise<void> } {
  // As the Host hands it to every Pickle (`HostSupervisor.launchValues`).
  const agentDir = input.env.PI_CODING_AGENT_DIR?.trim() || path.join(homedir(), ".pi", "agent");
  const store = new PluginCatalogStore(input.appSupportDir);
  const service = new PluginCatalogService({
    store,
    agentDir,
    bundled: new BundledPlugins({ resourcesDir: input.resourcesDir ?? bundledResourcesDir(), agentDir, buildLabel: input.build ?? "" }),
    readCoreSettings: input.readCoreSettings,
    readFolders: input.readFolders,
    ...(input.log ? { log: input.log } : {}),
  });
  if (input.maintainsSkills) void store.ready.then(() => service.maintainSkills(input.build ?? ""));
  return { service, ready: store.ready };
}
