/** Package sources as Pi's settings hold them (`PickyCuratedPluginInstaller`). */

const PREFIX = "npm:";

function split(source: string): { name: string; version?: string } | undefined {
  if (!source.startsWith(PREFIX)) return undefined;
  const text = source.slice(PREFIX.length);
  const at = text.lastIndexOf("@");
  return at > 0 && at < text.length - 1 ? { name: text.slice(0, at), version: text.slice(at + 1) } : { name: text };
}

/** `npm:@scope/name@1.2.3` and `npm:@scope/name` are the same package. */
export const packageIdentity = (source: string): string => { const parts = split(source); return parts ? PREFIX + parts.name : source; };
export const packageName = (source: string): string | undefined => split(source)?.name || undefined;
/** Only an exact version pins a package; a range or a tag still gets updates. */
export const isPinnedSource = (source: string): boolean => /^\d+\.\d+\.\d+$/.test(split(source)?.version ?? "");

/** Pi's own files: the `packages` list of its settings, and the `package.json` of each installed package by name. */
export interface PackageFiles {
  /** A plain source, or an object once some of the package's resources are off. */
  packages: readonly (string | { source: string })[];
  manifests: Readonly<Record<string, { name?: string; version?: string }>>;
}

export interface InstalledPackage {
  /** As the settings write it, which is what a removal must name. */
  source: string;
  isPinned: boolean;
  version?: string;
}

export function installedPackage(source: string, { packages, manifests }: PackageFiles): InstalledPackage | undefined {
  const identity = packageIdentity(source);
  const found = packages.map((entry) => (typeof entry === "string" ? entry : entry.source)).find((entry) => packageIdentity(entry) === identity);
  if (found === undefined) return undefined;
  const name = packageName(source);
  const manifest = name === undefined ? undefined : manifests[name];
  // A manifest of another package says nothing about this one.
  const version = manifest?.name === name ? manifest?.version?.trim() : undefined;
  return { source: found, isPinned: isPinnedSource(found), ...(version ? { version } : {}) };
}
