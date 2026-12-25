/** The Host's side of the Plugins page for the harness and the tests: its own catalog and rules on a disk that lives in the page. */
import { signal } from "@preact/signals";
import { PLUGIN_CATALOG } from "@src/host/plugins/catalog-data";
import { decidePlugins } from "@src/host/plugins/decisions";
import { isPinnedSource, packageIdentity } from "@src/host/plugins/package-source";
import type { PackageConflict, PluginActivity, PluginCatalog, PluginHost } from "../../src/hub/plugins/model/catalog";
import type { BundledPluginState } from "@src/host/plugin-catalog-protocol";

export interface PluginDisk {
  /** As Pi's settings write them. */
  packages: readonly string[];
  /** By package source without its version. */
  versions: Readonly<Record<string, string>>;
  bundled: readonly BundledPluginState[];
  updates?: PluginHost["updates"];
  conflicts: readonly PackageConflict[];
  kept: readonly string[];
  activity?: PluginActivity;
  language: string;
}

export function createPluginHost(start: Partial<PluginDisk> = {}, catalog: PluginCatalog = PLUGIN_CATALOG) {
  let disk: PluginDisk = { packages: [], versions: {}, bundled: [], conflicts: [], kept: [], language: "en", ...start };
  const answer = (): PluginHost => {
    const packages = Object.fromEntries(catalog.plugins.flatMap(({ id, source }) => {
      const own = disk.packages.find((other) => packageIdentity(other) === source);
      const version = disk.versions[source];
      return own === undefined ? [] : [[id, { source: own, isPinned: isPinnedSource(own), ...(version === undefined ? {} : { version }) }]];
    }));
    const { updates, conflicts, kept, activity, language, bundled } = disk;
    return { catalog, states: decidePlugins(catalog, { packages, bundled, language, kept, conflicts, ...(updates ? { updates: updates.sources } : {}), ...(activity ? { activity } : {}) }), ...(updates ? { updates } : {}), conflicts };
  };
  const host = signal<PluginHost>(answer());
  return {
    host,
    disk: (): PluginDisk => disk,
    change(part: Partial<PluginDisk>): void {
      disk = { ...disk, ...part };
      host.value = answer();
    },
  };
}
