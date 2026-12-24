/**
 * Applies plugin changes to the running conversations as soon as they are made (`PickyPluginReloadController`). The Host passes
 * `reloadPlugins` to every daemon and says how many got it; each answers with its own `pluginsReloaded`. Nobody presses a button
 * unless that failed.
 */
import { signal, type ReadonlySignal } from "@preact/signals";
import type { EventEnvelope } from "@src/protocol";
import { t } from "../../../i18n";

type Reloaded = Pick<Extract<EventEnvelope, { type: "pluginsReloaded" }>, "requestId" | "pickyReloaded" | "pickleReloadedCount" | "pickleAbortedCount" | "pickleDeferredCount" | "failedCount">;

export type ReloadEvent =
  | ({ type: "pluginsReloaded" } & Partial<Reloaded>)
  /** Pi's `mcp.json` changed, whoever changed it. Conversations read it only when they start. */
  | { type: "mcpServersChanged" }
  | { type: "connected" }
  /** `message`: the connection reported a fault instead of closing. */
  | { type: "disconnected"; message?: string }
  | { type: "error"; commandId?: string; message: string };

export interface ReloadPort {
  /** Sends `reloadPlugins` with this id. How many daemons received it. */
  broadcast(id: string): Promise<number>;
}

export interface ReloadState {
  hasPendingChanges: boolean;
  isReloading: boolean;
  error?: string;
  /** Grows with every reload that ended, for lists that read load results again. */
  finished: number;
}
/** The change is not in the conversations yet, and nothing is under way. */
export const needsAttention = ({ hasPendingChanges, isReloading, error }: ReloadState): boolean => hasPendingChanges && !isReloading && error !== undefined;

export interface PluginReloader {
  state: ReadonlySignal<ReloadState>;
  noteChanged(): void;
  reload(): Promise<void>;
  receive(event: ReloadEvent): void;
}

/** Daemons reload conversations one by one, so a short limit would report a failure while the work goes on. */
const ANSWER_LIMIT_MS = 60_000;

interface Flight {
  id: string;
  /** The change it carries. */
  change: number;
  /** Unknown until the Host says; answers that come before that only count. */
  expected?: number;
  received: number;
  failed: number;
  timer: ReturnType<typeof setTimeout>;
}

export function createReloader({ broadcast }: ReloadPort, newId: () => string = () => crypto.randomUUID()): PluginReloader {
  const state = signal<ReloadState>({ hasPendingChanges: false, isReloading: false, finished: 0 });
  const set = (part: Partial<ReloadState>): void => { state.value = { ...state.peek(), ...part }; };
  let changes = 0;
  let flight: Flight | undefined;
  /** Only a daemon that could not be reached is tried again by itself. */
  let failedToReach = false;

  const land = (error: string, isUnreachable: boolean): void => {
    clearTimeout(flight?.timer);
    flight = undefined;
    failedToReach = isUnreachable;
    set({ isReloading: false, error });
  };
  const finish = ({ change, failed, timer }: Flight): void => {
    clearTimeout(timer);
    flight = undefined;
    const changedMeanwhile = changes > change;
    set({ isReloading: false, hasPendingChanges: changedMeanwhile || failed > 0, error: failed > 0 ? t("status.extensions.reload.error.sessions") : undefined, finished: state.peek().finished + 1 });
    if (changedMeanwhile) void reload();
  };
  const isComplete = ({ expected, received }: Flight): boolean => expected !== undefined && received >= expected;

  async function reload(): Promise<void> {
    if (flight) return;
    const id = newId();
    const own: Flight = { id, change: changes, received: 0, failed: 0, timer: setTimeout(() => { if (flight?.id === id) land(t("status.extensions.reload.error.timeout"), true); }, ANSWER_LIMIT_MS) };
    flight = own;
    failedToReach = false;
    set({ isReloading: true, error: undefined });
    try {
      own.expected = await broadcast(id);
      if (flight === own && isComplete(own)) finish(own);
    } catch (cause) {
      if (flight === own) land(cause instanceof Error ? cause.message : String(cause), true);
    }
  }

  return {
    state, reload,
    noteChanged() {
      changes += 1;
      set({ hasPendingChanges: true, error: undefined });
      void reload();
    },
    receive(event) {
      switch (event.type) {
        case "mcpServersChanged": return this.noteChanged();
        case "connected":
          if (state.peek().hasPendingChanges && failedToReach) void reload();
          return;
        case "disconnected":
          if (flight) land(event.message ?? t("status.extensions.reload.error.disconnected"), true);
          return;
        case "error":
          if (flight && event.commandId === flight.id) land(event.message, false);
          return;
        case "pluginsReloaded":
          if (!flight || (event.requestId !== undefined && event.requestId !== flight.id)) return;
          flight.received += 1;
          flight.failed += event.failedCount ?? 0;
          if (isComplete(flight)) finish(flight);
      }
    },
  };
}
