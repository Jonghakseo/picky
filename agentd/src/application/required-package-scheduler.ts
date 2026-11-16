import { logAgentd } from "../local-log.js";

/** Short enough to matter, long enough to stay off the startup path. */
export const REQUIRED_PACKAGE_INITIAL_DELAY_MS = 15_000;
/** While a check keeps failing (offline, a registry outage), try again this often. */
export const REQUIRED_PACKAGE_RETRY_DELAY_MS = 30 * 60_000;

/** A check put off because a scheduled job was running; jobs are short, so look again soon. */
export const REQUIRED_PACKAGE_DEFERRED_DELAY_MS = 5 * 60_000;

export interface RequiredPackageSchedulerOptions {
  /** One check. `failed` and `deferred` are retried; `blocked` (a conflict) is final for this run. */
  run(): Promise<{ status: string }>;
  initialDelayMs?: number;
  retryDelayMs?: number;
  deferredDelayMs?: number;
}

/**
 * Runs the required-package check shortly after startup and repeats it while it fails. The timers never
 * keep the process alive, and `stop` cancels the pending one.
 */
export class RequiredPackageScheduler {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly options: RequiredPackageSchedulerOptions) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.schedule(this.options.initialDelayMs ?? REQUIRED_PACKAGE_INITIAL_DELAY_MS);
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => { void this.tick(); }, delayMs);
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    this.timer = undefined;
    let status: string;
    try {
      status = (await this.options.run()).status;
    } catch (error) {
      logAgentd("required package check threw", { error: error instanceof Error ? error.message : String(error) });
      status = "failed";
    }
    if (!this.running) return;
    if (status === "failed") this.schedule(this.options.retryDelayMs ?? REQUIRED_PACKAGE_RETRY_DELAY_MS);
    else if (status === "deferred") this.schedule(this.options.deferredDelayMs ?? REQUIRED_PACKAGE_DEFERRED_DELAY_MS);
  }
}

/**
 * Whether this process keeps the required packages in place: the primary daemon on macOS with the real Pi
 * runtime (Cron's LaunchAgent is a macOS feature). Tests, CI and VM gates set `PICKY_SKIP_REQUIRED_PACKAGES=1`.
 */
export function shouldEnsureRequiredPackages(input: {
  mode: "primary" | "child";
  useMockRuntime: boolean;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
}): boolean {
  return input.mode === "primary"
    && !input.useMockRuntime
    && input.platform === "darwin"
    && input.env.PICKY_SKIP_REQUIRED_PACKAGES !== "1";
}
