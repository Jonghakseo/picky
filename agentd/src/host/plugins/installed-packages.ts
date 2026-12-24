import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CatalogPlugin } from "../plugin-catalog-protocol.js";
import type { InstalledPackage } from "./decisions.js";
import { isPinnedSource, packageIdentity, packageName } from "./package-source.js";

/**
 * Which packages of the catalog are installed, read from Pi's own files: the `packages` of `<agent dir>/settings.json`, and the manifest of
 * each package for its version (`PickyCuratedPluginInstaller.status` and `installedVersion`). Pi writes both; nothing is changed here.
 */
export async function readInstalledPackages(agentDir: string, plugins: readonly Pick<CatalogPlugin, "id" | "source">[]): Promise<Record<string, InstalledPackage>> {
  const settings = await readJson(path.join(agentDir, "settings.json"));
  const entries = Array.isArray(settings?.packages) ? (settings.packages as unknown[]) : [];
  // A plain source, or `{ "source": ... }` once some of the package's resources are off.
  const sources = entries.map((entry) => (isRecord(entry) ? entry.source : entry)).filter((source) => typeof source === "string");
  const found = await Promise.all(plugins.map(async ({ id, source }): Promise<[string, InstalledPackage] | undefined> => {
    const installed = sources.find((other) => packageIdentity(other) === packageIdentity(source));
    if (installed === undefined) return undefined;
    const version = await installedVersion(agentDir, source);
    return [id, { source: installed, isPinned: isPinnedSource(installed), ...(version === undefined ? {} : { version }) }];
  }));
  return Object.fromEntries(found.filter((entry) => entry !== undefined));
}

async function installedVersion(agentDir: string, source: string): Promise<string | undefined> {
  const name = packageName(source);
  if (name === undefined) return undefined;
  const manifest = await readJson(path.join(agentDir, "npm", "node_modules", ...name.split("/"), "package.json"));
  // A manifest of another package says nothing about this one.
  if (manifest?.name !== name || typeof manifest.version !== "string" || manifest.version.trim() === "") return undefined;
  return manifest.version;
}

async function readJson(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
