/**
 * What the system allows Picky (`PickyPermissionMonitor`). The shell is asked every 1.5 seconds while this client is the user's desktop,
 * because the user changes it in the system's settings and nothing tells of it. Any other client, a test's among them, never asks.
 */
import { errorMessage, type Log } from "../log";
import type { PermissionId, PermissionsState } from "../page/protocol-accounts";
import type { ShellPort } from "../shell/port";

export const PERMISSION_POLL_MS = 1_500;

export interface PermissionsOptions {
  shell?: Pick<ShellPort, "permissions" | "requestPermission">;
  onChanged(): void;
  /** `PICKY_FORCE_PERMISSIONS_MISSING=1`: everything reads as missing from the first answer on, to look at setup without taking anything back. */
  forceMissing?: boolean;
  pollMs?: number;
  log: Log;
}

export class Permissions {
  private known: Array<{ id: PermissionId; isGranted: boolean }> | null = null;
  private readonly requesting = new Set<PermissionId>();
  private timer?: NodeJS.Timeout;
  private isWatching = false;
  private hasFailed = false;

  constructor(private readonly options: PermissionsOptions) {}

  state(): PermissionsState {
    return { permissions: this.known?.map((permission) => ({ ...permission, ...(this.requesting.has(permission.id) ? { isBusy: true as const } : {}) })) ?? null };
  }

  /** Null until the shell answered once. */
  get list(): ReadonlyArray<{ id: PermissionId; isGranted: boolean }> | null {
    return this.known;
  }

  setWatching(isWatching: boolean): void {
    if (this.isWatching === isWatching) return;
    this.isWatching = isWatching;
    clearTimeout(this.timer);
    if (isWatching) void this.poll();
  }

  /** The user pressed the button of one. Again while that is under way does nothing. */
  async request(id: PermissionId): Promise<void> {
    const { shell } = this.options;
    if (!shell || this.requesting.has(id) || this.known?.find((permission) => permission.id === id)?.isGranted !== false) return;
    this.requesting.add(id);
    this.options.onChanged();
    try {
      await shell.requestPermission(id);
      await this.refresh();
    } finally {
      this.requesting.delete(id);
      this.options.onChanged();
    }
  }

  private async poll(): Promise<void> {
    await this.refresh();
    if (!this.isWatching) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.poll(), this.options.pollMs ?? PERMISSION_POLL_MS);
  }

  private async refresh(): Promise<void> {
    const { shell, forceMissing = false, log, onChanged } = this.options;
    if (!shell) return;
    let next: typeof this.known;
    try {
      next = (await shell.permissions()).map(({ id, isGranted }) => ({ id, isGranted: isGranted && !forceMissing }));
      this.hasFailed = false;
    } catch (error) {
      if (!this.hasFailed) log("the shell did not say what the system allows", { error: errorMessage(error) });
      this.hasFailed = true;
      // What was known stands. A shell that cannot tell asks for nothing: Picky must not wait for it for good.
      next = this.known ?? [];
    }
    if (JSON.stringify(next) === JSON.stringify(this.known)) return;
    this.known = next;
    onChanged();
  }
}
