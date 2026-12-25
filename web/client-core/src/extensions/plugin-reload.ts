/**
 * Applies changes of plugins, MCP servers, and subagents to the running conversations as soon as they are made
 * (`PickyPluginReloadController`). The Host passes `reloadPlugins` to every daemon and says how many got it (`commandFanout`); each
 * answers with its own `pluginsReloaded`. Nobody presses a button unless that failed.
 */
import type { HostFrame, HostStream, HostStreamListener } from "../host/host-client";
import { HostCommandError } from "../host/errors";
import { errorMessage } from "../log";
import type { PluginReloadState } from "../page/protocol-plugins";

/** Daemons reload conversations one by one, so a short limit would report a failure while the work goes on. */
const ANSWER_LIMIT_MS = 60_000;

interface Flight {
  stream?: HostStream;
  /** The change it carries. */
  change: number;
  /** Unknown until the Host says. */
  expected?: number;
  received: number;
  failed: number;
  timer: NodeJS.Timeout;
}

export interface PluginReloadOptions {
  /** Throws when there is no connection. */
  openStream(command: HostFrame, listener: HostStreamListener): HostStream;
  onChanged(): void;
  answerLimitMs?: number;
}

export class PluginReload {
  private current: PluginReloadState = { hasPendingChanges: false, isReloading: false, error: null, finished: 0 };
  private changes = 0;
  private flight?: Flight;
  /** Only a daemon that could not be reached is tried again by itself. */
  private failedToReach = false;

  constructor(private readonly options: PluginReloadOptions) {}

  state(): PluginReloadState {
    return this.current;
  }

  noteChanged(): void {
    this.changes += 1;
    this.set({ hasPendingChanges: true, error: null });
    this.reload();
  }

  reload(): void {
    if (this.flight) return;
    const flight: Flight = { change: this.changes, received: 0, failed: 0, timer: setTimeout(() => this.land(flight, { code: "timeout" }, true), this.options.answerLimitMs ?? ANSWER_LIMIT_MS) };
    this.flight = flight;
    this.failedToReach = false;
    this.set({ isReloading: true, error: null });
    try {
      flight.stream = this.options.openStream({ type: "reloadPlugins" }, { onEvent: () => {}, onFail: (error) => this.failed(flight, error) });
    } catch (error) {
      this.failed(flight, error);
    }
  }

  receive(frame: HostFrame): void {
    const { flight } = this;
    if (!flight) return;
    if (frame.type === "commandFanout" && frame.commandId === flight.stream?.id) flight.expected = Number(frame.daemonCount);
    else if (frame.type === "pluginsReloaded" && (frame.requestId === undefined || frame.requestId === flight.stream?.id)) {
      flight.received += 1;
      flight.failed += typeof frame.failedCount === "number" ? frame.failedCount : 0;
    } else return;
    if (flight.expected !== undefined && flight.received >= flight.expected) this.finish(flight);
  }

  connected(): void {
    if (this.current.hasPendingChanges && this.failedToReach) this.reload();
  }

  stop(): void {
    clearTimeout(this.flight?.timer);
  }

  private failed(flight: Flight, error: unknown): void {
    if (error instanceof HostCommandError) this.land(flight, { code: "refused", message: errorMessage(error) }, false);
    else this.land(flight, { code: "disconnected" }, true);
  }

  private land(flight: Flight, error: NonNullable<PluginReloadState["error"]>, isUnreachable: boolean): void {
    if (this.flight !== flight) return;
    this.end(flight);
    this.failedToReach = isUnreachable;
    this.set({ isReloading: false, error });
  }

  private finish(flight: Flight): void {
    this.end(flight);
    const changedMeanwhile = this.changes > flight.change;
    this.set({ isReloading: false, hasPendingChanges: changedMeanwhile || flight.failed > 0, error: flight.failed > 0 ? { code: "sessions" } : null, finished: this.current.finished + 1 });
    if (changedMeanwhile) this.reload();
  }

  private end(flight: Flight): void {
    clearTimeout(flight.timer);
    flight.stream?.close();
    this.flight = undefined;
  }

  private set(part: Partial<PluginReloadState>): void {
    this.current = { ...this.current, ...part };
    this.options.onChanged();
  }
}
