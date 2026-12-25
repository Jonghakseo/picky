/** The plugins Picky offers, as the Host sends them (agentd/src/host/plugins/catalog-data.ts). Texts are keys of the string catalog. */
import type { PackageConflict, PluginActivity, PluginAdvice, PluginCatalog, PluginState, PluginStates } from "@src/host/plugin-catalog-protocol";
import type { SymbolName } from "../../../icon/Icon";

export type { PackageConflict, PluginActivity, PluginAdvice, PluginCatalog, PluginState, PluginStates };
type HostPlugin = PluginCatalog["plugins"][number];
export type Recommendation = PluginCatalog["recommendations"][number];
/** `title` is a key too. */
export type Category = PluginCatalog["categories"][number];
export type CategoryId = Category["id"];
/** Extensions are code (tools, commands, hooks); skills are instructions. Each has a tab. */
export type ResourceKind = HostPlugin["kind"];
export type CatalogPlugin = Omit<HostPlugin, "icon"> & { icon: SymbolName };

/** The catalog with what is installed. Each part is absent until the Host sent it. */
export interface PluginHost {
  catalog?: PluginCatalog;
  states?: PluginStates;
  updates?: { sources: readonly string[]; latestVersions: Readonly<Record<string, string>> };
  conflicts: readonly PackageConflict[];
}
