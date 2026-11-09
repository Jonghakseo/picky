import type { DaemonId } from "./session-directory.js";

/** A reload sent to every daemon counts as in flight until each answers, and at most this long. */
const FANOUT_COMMAND_BOUND_MS = 60_000;

/**
 * The reloads one client sent to every daemon (`reloadPlugins`, `reloadPiAuthentication`), each with the daemons that have not
 * answered it yet. While one is in flight the child lifecycle lets no child leave (`SessionEndpoint.fanoutInFlight`). A daemon that
 * leaves owes nothing any more, and a reload nobody finishes answering stops counting after `FANOUT_COMMAND_BOUND_MS`.
 */
export class FanoutCommands {
  private readonly commands = new Map<string, { awaiting: Set<DaemonId>; timer: NodeJS.Timeout }>();

  get inFlight(): boolean {
    return this.commands.size > 0;
  }

  track(commandId: string, daemons: Iterable<DaemonId>): void {
    const timer = setTimeout(() => this.commands.delete(commandId), FANOUT_COMMAND_BOUND_MS);
    timer.unref?.();
    this.commands.set(commandId, { awaiting: new Set(daemons), timer });
  }

  /** `daemon` answered `commandId` with an ack or an error. */
  noteAnswer(daemon: DaemonId, commandId: unknown): void {
    if (typeof commandId !== "string") return;
    const command = this.commands.get(commandId);
    if (command?.awaiting.delete(daemon) && command.awaiting.size === 0) this.end(commandId);
  }

  /** `daemon`'s connection closed: no reload waits for its answer any more. */
  forgetDaemon(daemon: DaemonId): void {
    for (const [commandId, command] of this.commands) if (command.awaiting.delete(daemon) && command.awaiting.size === 0) this.end(commandId);
  }

  clear(): void {
    for (const command of this.commands.values()) clearTimeout(command.timer);
    this.commands.clear();
  }

  private end(commandId: string): void {
    const command = this.commands.get(commandId);
    if (command) clearTimeout(command.timer);
    this.commands.delete(commandId);
  }
}
