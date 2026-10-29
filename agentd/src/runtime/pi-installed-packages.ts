import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";

export interface PiInstalledPackagesOptions {
  cwd: string;
  agentDir?: string;
  createSettingsManager?: (cwd: string, agentDir: string) => Pick<SettingsManager, "getPackages">;
}

/**
 * Whether an npm package (`@scope/name`, any version) is in the user's Pi
 * package list. Reads the settings file on every call, so an install or removal
 * made in the Hub is seen without a restart.
 */
export function isPiNpmPackageInstalled(packageName: string, options: PiInstalledPackagesOptions): boolean {
  const agentDir = options.agentDir ?? getAgentDir();
  const settings = (options.createSettingsManager ?? ((cwd, dir) => SettingsManager.create(cwd, dir)))(options.cwd, agentDir);
  return settings.getPackages().some((entry) => npmPackageName(typeof entry === "string" ? entry : entry.source) === packageName);
}

/** `npm:@scope/name@1.2.3` → `@scope/name`; other sources → undefined. */
export function npmPackageName(source: string): string | undefined {
  const match = /^npm:(@[^/@\s]+\/[^@\s]+|[^@/\s]+)(?:@[^\s]+)?$/.exec(source.trim());
  return match?.[1];
}
