import { homedir } from "node:os";
import { ConnectionInfoPublisher, type PickyAgentdConnectionInfo } from "../connection-info-store.js";
import { PROTOCOL_VERSION } from "../protocol-base.js";
import type { LogField } from "../local-log.js";

export interface HostConnectionFileOptions {
  appSupportDir: string;
  /** The token the Host shares with every daemon and every client of its session endpoint. */
  token: string;
  /** The port the Host's session endpoint is bound to. */
  port: number;
  pid: number;
  startedAt: string;
  /** The default Pickle folder until the primary reports the user's own (`pickleAgent.defaultCwd`). */
  fallbackCwd?: string;
  /** The version of the app that started this Host, when it passed one. */
  appVersion?: string;
  hostBuildId: string;
  hostLifetime: "app" | "background";
  hostRunId: string;
  /** The primary's port while it is ready. */
  primaryPort: () => number | undefined;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

/**
 * The Host's `agentd-connection.json` (docs/multi-platform-plan.md 6.7, step 2f, F10): where the `picky` CLI, `picky-debug`, the Pi
 * handoff extension, and the Mac app's Edge Read Aloud find the Host. `url` is the Host's session endpoint, which behaves like one
 * daemon and reaches a Pickle in whichever daemon holds it. `primaryHttpUrl` is the primary's own HTTP base, which the Host cannot
 * serve for it. `defaultCwd` is the user's default Pickle folder, kept current from the primary. The file is written atomically with
 * mode 0600, replacing whatever an earlier run left behind, and removed when the Host stops.
 */
export class HostConnectionFile {
  private readonly publisher: ConnectionInfoPublisher;
  private defaultCwd: string;

  constructor(private readonly options: HostConnectionFileOptions) {
    this.defaultCwd = options.fallbackCwd?.trim() || homedir();
    this.publisher = new ConnectionInfoPublisher(options.appSupportDir, () => this.info());
  }

  /** The user's default Pickle folder changed: the file says so. */
  setDefaultCwd(cwd: string): void {
    if (cwd === this.defaultCwd) return;
    this.defaultCwd = cwd;
    void this.publish();
  }

  /** Writes the file as it is now. Never rejects: a failed write is logged and the next change writes again. */
  publish(): Promise<void> {
    return this.publisher.publish().then(
      () => undefined,
      (error: unknown) => this.options.log?.("connection file write failed", { error: error instanceof Error ? error.message : String(error) }),
    );
  }

  /** After this nothing writes the file again. */
  async remove(): Promise<void> {
    await this.publisher.remove().catch((error: unknown) => this.options.log?.("connection file remove failed", { error: error instanceof Error ? error.message : String(error) }));
  }

  private info(): PickyAgentdConnectionInfo {
    const primaryPort = this.options.primaryPort();
    return {
      protocolVersion: PROTOCOL_VERSION,
      url: `ws://127.0.0.1:${this.options.port}`,
      ...(primaryPort === undefined ? {} : { primaryHttpUrl: `http://127.0.0.1:${primaryPort}` }),
      token: this.options.token,
      port: this.options.port,
      pid: this.options.pid,
      appSupportDir: this.options.appSupportDir,
      defaultCwd: this.defaultCwd,
      startedAt: this.options.startedAt,
      ...(this.options.appVersion ? { appVersion: this.options.appVersion } : {}),
      hostBuildId: this.options.hostBuildId,
      hostLifetime: this.options.hostLifetime,
      hostRunId: this.options.hostRunId,
    };
  }
}
