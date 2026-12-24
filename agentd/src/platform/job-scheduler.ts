/**
 * Whether scheduled jobs (the curated Cron extension) can run here. The extension keeps its daemon alive with a macOS LaunchAgent and
 * ends jobs with POSIX signals; it has no Windows form yet (audit items CR-01, CR-02). There Picky says so before it changes anything,
 * instead of failing at `launchctl`.
 */
export const CRON_UNSUPPORTED_MESSAGE = "Scheduled jobs are not supported on Windows yet.";

export function cronUnsupportedMessage(platform: NodeJS.Platform = process.platform): string | undefined {
  return platform === "win32" ? CRON_UNSUPPORTED_MESSAGE : undefined;
}
