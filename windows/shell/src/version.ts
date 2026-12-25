/** The version as the foot of the Hub's sidebar shows it (`formatAppVersion`); undefined shows nothing. `build` is absent in a build that has no number. */
export function versionText(version: string | undefined, build?: string): string | undefined {
  const [name, number] = [version?.trim(), build?.trim()];
  if (!name) return undefined;
  return number ? `Picky ${name} (${number})` : `Picky ${name}`;
}
