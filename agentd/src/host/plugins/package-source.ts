/** Package sources as Pi's settings hold them (`PickyCuratedPluginInstaller`). Nothing of Node here. */

const PREFIX = "npm:";

function split(source: string): { name: string; version?: string } | undefined {
  if (!source.startsWith(PREFIX)) return undefined;
  const text = source.slice(PREFIX.length);
  const at = text.lastIndexOf("@");
  return at > 0 && at < text.length - 1 ? { name: text.slice(0, at), version: text.slice(at + 1) } : { name: text };
}

/** `npm:@scope/name@1.2.3` and `npm:@scope/name` are the same package. */
export function packageIdentity(source: string): string {
  const parts = split(source);
  return parts ? PREFIX + parts.name : source;
}

export function packageName(source: string): string | undefined {
  return split(source)?.name || undefined;
}

/** Only an exact version pins a package; a range or a tag still gets updates. */
export function isPinnedSource(source: string): boolean {
  return /^\p{Nd}+\.\p{Nd}+\.\p{Nd}+$/u.test(split(source)?.version ?? "");
}
