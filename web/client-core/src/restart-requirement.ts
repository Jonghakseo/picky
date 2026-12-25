/**
 * Which change of the settings waits for a restart (`PickyRestartRequirement`): only Pi's folder, which a Host reads once, when it starts.
 * What this run of the Host uses is what the settings said when it was met first, so a Host that started again is up to date.
 */
import { homedir } from "node:os";
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import { piAgentDir } from "@src/host/background-environment";

export class RestartRequirement {
  private applied?: { runId: string | undefined; piAgentDir: string };

  constructor(private readonly environment: NodeJS.ProcessEnv, private readonly homeDir = homedir()) {}

  /** The settings as the Host has them, on a connection to its run `runId`. */
  hostSaid(settings: AppSettings, runId: string | undefined): void {
    if (this.applied && this.applied.runId === runId) return;
    this.applied = { runId, piAgentDir: this.resolved(settings) };
  }

  isRequired(settings: AppSettings): boolean {
    return this.applied !== undefined && this.applied.piAgentDir !== this.resolved(settings);
  }

  private resolved(settings: AppSettings): string {
    return piAgentDir(settings, this.environment, this.homeDir);
  }
}
