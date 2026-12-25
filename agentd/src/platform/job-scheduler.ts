/**
 * Who runs the scheduled jobs of the Cron extension's store. On macOS (and Linux) the extension's own daemon does, which a LaunchAgent
 * keeps running. That daemon cannot run on Windows (it proves its identity with `ps`, ends jobs with POSIX signals, and listens on socket
 * files), so there the Host is the scheduler, the `cron` tool is Picky's own, and the package is neither needed nor loaded.
 */
export function hostRunsScheduledJobs(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32";
}

export const CRON_BUILT_IN_MESSAGE = "Scheduled jobs are part of Picky on Windows, so there is no package to install.";

/** Why the Cron package is not installed or updated on this system, or undefined where it is. */
export function cronPackageRefusal(platform: NodeJS.Platform = process.platform): string | undefined {
  return hostRunsScheduledJobs(platform) ? CRON_BUILT_IN_MESSAGE : undefined;
}
