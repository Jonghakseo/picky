import type { LogField } from "../local-log.js";
import type { HostWork } from "./lifecycle-protocol.js";

/**
 * Retiring a Host for the build that replaces it (docs/host-background-mode.md, "U4: version handover").
 *
 * A newer app that finds a Host of another build sends `retireHost`. With `when: "now"` the Host stops at once, the way
 * `stopHost` does, and exits 75 so launchd starts the Host of `Runtime/current`; the next Host's restart recovery picks up what
 * was cut off. With `when: "idle"` the Host first finishes what is running: it refuses new work (`refusesWhileRetiring`) and
 * exits 75 the first time it reads no work left twice in a row. Sending `now` while it waits cuts the wait short.
 *
 * States: serving -> waiting (idle requested) -> exiting; serving or waiting -> exiting (now). Nothing leaves `exiting`, and
 * nothing goes back to `serving`: a Host that was asked to retire is never asked to stay.
 */
export const HOST_RETIRING_CODE = "hostRetiring";
/** Seen in the CLI, on the phone, and in a Pickle's tool result, so it says what to do. */
export const HOST_RETIRING_MESSAGE =
  "Picky is switching to its updated version after the work already running finishes, so it is not starting new work now. Try again once the switch is done, or switch now from Picky.";

export type RetireWhen = "idle" | "now";

/** How many pieces of work are left: what the app shows while it waits. */
export function remainingWork(work: HostWork): number {
  return work.runningPickles + (work.mainTurnRunning ? 1 : 0) + work.runningTasks;
}
export type RetirementPhase = "serving" | "waiting" | "exiting";

/** Between reads of the work while waiting. The app's own poll of `hostStatus` is slower, so it never sees a stale count for long. */
export const DEFAULT_RETIRE_POLL_MS = 2_000;
/** Consecutive reads with no work before the Host exits: one read can fall between a command that was accepted and the turn it starts. */
export const IDLE_READS_TO_EXIT = 2;

export interface HostRetirementOptions {
  /** Reads what is still running. Throws when it cannot tell (the primary did not answer): that read does not count as idle. */
  readWork(): Promise<HostWork>;
  /** Stops the Host with exit code 75. Called once. */
  exit(): void;
  pollMs?: number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

export class HostRetirement {
  private phase: RetirementPhase = "serving";
  /** The Host is stopping for another reason: a read in flight does not schedule another. */
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;
  private idleReads = 0;
  private work: HostWork | undefined;
  private readonly pollMs: number;

  constructor(private readonly options: HostRetirementOptions) {
    this.pollMs = options.pollMs ?? DEFAULT_RETIRE_POLL_MS;
  }

  /** New work is refused from the moment either `retire` arrives. */
  get retiring(): boolean {
    return this.phase !== "serving";
  }

  get state(): RetirementPhase {
    return this.phase;
  }

  /** The last work read while waiting, for `hostStatus`. */
  get lastWork(): HostWork | undefined {
    return this.work;
  }

  retire(when: RetireWhen): void {
    if (this.phase === "exiting" || this.stopped) return;
    if (when === "now") {
      this.options.log?.("host retiring now");
      this.finish();
      return;
    }
    if (this.phase === "waiting") return;
    this.phase = "waiting";
    this.options.log?.("host retiring once idle");
    void this.check();
  }

  /** The Host is stopping for another reason: no further reads. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private async check(): Promise<void> {
    this.timer = undefined;
    if (this.phase !== "waiting") return;
    try {
      this.work = await this.options.readWork();
      this.idleReads = remainingWork(this.work) === 0 ? this.idleReads + 1 : 0;
    } catch (error) {
      this.idleReads = 0;
      this.options.log?.("host retirement could not read the work left", { error: error instanceof Error ? error.message : String(error) });
    }
    if (this.phase !== "waiting" || this.stopped) return;
    if (this.idleReads >= IDLE_READS_TO_EXIT) {
      this.options.log?.("host retiring, no work left");
      this.finish();
      return;
    }
    this.timer = setTimeout(() => void this.check(), this.pollMs);
  }

  private finish(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.phase = "exiting";
    this.options.exit();
  }
}

type Frame = Record<string, unknown>;

/** Commands that always start new work: a Pickle, a turn, the main agent's turn, or a Task. */
const NEW_WORK_COMMANDS: ReadonlySet<string> = new Set([
  // A new Pickle.
  "createEmptyPickleSession",
  "createPickleFromHandoff",
  "duplicatePickleSession",
  "createTask",
  "createPickleFromExternal",
  "createPickleFromMain",
  // A new turn in a Pickle. A steer that reaches a working Pickle would only join its turn, but the Host cannot tell that
  // apart from one that starts a turn, so both wait.
  "followUp",
  "steer",
  "sendQueuedFollowUpNow",
  "sendScheduledMessageNow",
  // The main agent's turn.
  "routeTask",
  "submitMainFromExternal",
  // A Task: the Cron job runner falls back to its own run when Picky refuses one.
  "runScheduledJob",
]);

/** The refusal of a command while the Host retires, if it is refused. */
export function retiringRefusal(frame: Frame, retiring: (() => boolean) | undefined): { code: string; message: string } | undefined {
  return retiring?.() && refusesWhileRetiring(frame) ? { code: HOST_RETIRING_CODE, message: HOST_RETIRING_MESSAGE } : undefined;
}

/**
 * Whether a client's command is refused while the Host retires. Everything else goes on as usual: reading, answering a
 * question, stopping work, archiving, settings. A question's answer lets running work finish; a stop makes it finish sooner.
 */
export function refusesWhileRetiring(frame: Frame): boolean {
  const type = typeof frame.type === "string" ? frame.type : "";
  if (NEW_WORK_COMMANDS.has(type)) return true;
  if (type === "controlPickle") return frame.pickleAction === "steer" || frame.pickleAction === "followUp";
  if (type === "controlMainTask") return frame.action === "resume";
  if (type === "resolveMainDelegation") return frame.choice === "pickle" || frame.choice === "task";
  return false;
}

const CREATION_COMMANDS: ReadonlySet<string> = new Set([
  "createEmptyPickleSession", "createPickleFromHandoff", "duplicatePickleSession", "createTask", "createPickleFromExternal", "createPickleFromMain",
]);

/**
 * Commands the Host accepted that start work no other count sees yet: a Pickle being created (a worktree being made, a child
 * starting) until its answer, and a Cron job's Task (`runScheduledJob`, which runs in the primary's own Task store, not the main
 * agent's) until its result. A retiring Host counts them as work, so it never exits under a command it already took.
 */
export class AcceptedWork {
  private readonly pending = new Map<object, Map<string, "pickle" | "task">>();

  /** A client's command, before the Host acts on it. */
  noteCommand(connection: object, frame: Frame): void {
    if (typeof frame.id !== "string" || typeof frame.type !== "string") return;
    const kind = CREATION_COMMANDS.has(frame.type) ? "pickle" : frame.type === "runScheduledJob" ? "task" : undefined;
    if (!kind) return;
    const commands = this.pending.get(connection) ?? new Map<string, "pickle" | "task">();
    commands.set(frame.id, kind);
    this.pending.set(connection, commands);
  }

  /** A frame on its way to the client: a creation ends at its ack or error, a Cron job's Task at its result or error. */
  noteSent(connection: object, text: string): void {
    const commands = this.pending.get(connection);
    if (!commands) return;
    for (const [id, kind] of commands) {
      if (!text.includes(`"commandId":"${id}"`)) continue;
      const ends = text.includes('"type":"error"') || text.includes(kind === "pickle" ? '"type":"ack"' : '"type":"scheduledJobResult"');
      if (ends) commands.delete(id);
    }
    if (commands.size === 0) this.pending.delete(connection);
  }

  /** The connection closed: what it was waiting for no longer has anyone to answer (a Cron run stops with its connection). */
  closed(connection: object): void {
    this.pending.delete(connection);
  }

  counts(): { pickles: number; tasks: number } {
    let pickles = 0;
    let tasks = 0;
    for (const commands of this.pending.values()) for (const kind of commands.values()) kind === "pickle" ? (pickles += 1) : (tasks += 1);
    return { pickles, tasks };
  }
}
