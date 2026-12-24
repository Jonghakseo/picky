import { readControlKey } from "../platform/control-key.js";
import { folderKey } from "../platform/paths.js";
import { ANSWER_TIMEOUT_MS, identifyProcess, usesPipes, type MaybePromise, type ProcessControlSeams, type ProcessIdentity } from "../platform/process-control.js";
import { runsOurDaemonEntry } from "./lingering-daemons.js";
import { isDaemonProcess, isPidAlive, processCommand } from "./process.js";

/** A daemon as the registry has it. */
export interface RecordedDaemon {
  pid: number;
  controlId?: string | undefined;
}

/** Whether a recorded daemon still is what the registry says, before the Host stops the process behind it. Synchronous on POSIX. */
export interface DaemonIdentity {
  /** It runs this Host's own daemon entry (`AdoptionEffects.isDaemonProcess`). */
  isDaemonProcess: (daemon: RecordedDaemon) => MaybePromise<boolean>;
  /** It runs a daemon entry of this support folder, of any build (`LingeringEffects.isOurDaemon`). */
  isOurDaemon: (daemon: RecordedDaemon) => MaybePromise<boolean>;
  /** `isOurDaemon` for a daemon it was already true for, right before a signal: it waits for nothing that has not started. */
  isStillOurDaemon: (daemon: RecordedDaemon) => MaybePromise<boolean>;
}

export interface DaemonIdentityOptions extends ProcessControlSeams {
  startingWaitMs?: number;
  key?: () => string | undefined;
  /** When every check has to be over (Windows): the one deadline of a starting Host's adoption plan. */
  deadlineAt?: number;
  /** The deadline came before a live process had its whole time to open its endpoint. The answer is "no", and nobody knows. */
  onUndecided?: (daemon: RecordedDaemon) => void;
}

/** How long a live process with no endpoint may still be a daemon that is only starting; `ps` had the same bound. */
const STARTING_WAIT_MS = 3_000;
const STARTING_POLL_MS = 100;
/** A Host that stops asks its lingering daemons once more; one that does not answer in this time is stopped as a hung one. */
const RECHECK_TIMEOUT_MS = 500;
/** Asked at least this long, also at the end of the plan: enough for a local pipe, and the pipe's existence alone says enough. */
const MIN_ANSWER_MS = 100;

/**
 * POSIX reads the command line. On Windows the process says itself which entry it runs and for which support folder (audit HP-06,
 * HP-07). One that has the pipe the registry names and says nothing is the recorded daemon, hung: leaving it alone would start a second
 * primary on the store it still holds.
 */
export function daemonIdentity(places: { daemonEntry: string; supportDir: string }, seams: DaemonIdentityOptions = {}): DaemonIdentity {
  if (!usesPipes(seams)) {
    const isOurDaemon = ({ pid }: RecordedDaemon): boolean => {
      const command = processCommand(pid);
      return command !== undefined && runsOurDaemonEntry(command, places);
    };
    return { isDaemonProcess: ({ pid }) => isDaemonProcess(pid, places.daemonEntry), isOurDaemon, isStillOurDaemon: isOurDaemon };
  }
  const key = seams.key ?? (() => readControlKey(places.supportDir));
  const same = (left: string, right: string): boolean => folderKey(left, seams.platform) === folderKey(right, seams.platform);
  type Answer = ProcessIdentity | "hung" | "no-endpoint" | undefined;
  const ask = async ({ pid, controlId }: RecordedDaemon, timeoutMs: number | undefined): Promise<Answer> => {
    const identity = await identifyProcess({ role: "daemon", pid, controlId, key: key() }, { ...seams, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
    if (identity === "unanswered") return "hung";
    if (typeof identity === "string") return identity === "no-endpoint" ? identity : undefined;
    return identity.supportDir !== undefined && same(identity.supportDir, places.supportDir) ? identity : undefined;
  };
  const deadlineAt = seams.deadlineAt ?? Number.POSITIVE_INFINITY;
  const answerTimeoutMs = seams.timeoutMs ?? ANSWER_TIMEOUT_MS;
  /** When each daemon was first asked about: its time to start runs once, whichever question comes first. */
  const askedAt = new Map<string, number>();
  /** Asks again while a live process has no endpoint: Node may not have come that far yet. */
  const identify = async (daemon: RecordedDaemon): Promise<Exclude<Answer, "no-endpoint">> => {
    const { pid, controlId } = daemon;
    if (controlId === undefined) return undefined;
    const startedAsking = askedAt.get(controlId) ?? Date.now();
    askedAt.set(controlId, startedAsking);
    const startedBy = startedAsking + (seams.startingWaitMs ?? STARTING_WAIT_MS);
    for (;;) {
      const answer = await ask(daemon, Math.min(answerTimeoutMs, Math.max(deadlineAt - Date.now(), MIN_ANSWER_MS)));
      if (answer !== "no-endpoint") return answer;
      if (!isPidAlive(pid) || Date.now() >= startedBy) return undefined;
      if (Date.now() >= deadlineAt) {
        seams.onUndecided?.(daemon);
        return undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, STARTING_POLL_MS));
    }
  };
  return {
    isDaemonProcess: async (daemon) => {
      const identity = await identify(daemon);
      return identity === "hung" || (identity !== undefined && same(identity.entryPath, places.daemonEntry));
    },
    isOurDaemon: async (daemon) => (await identify(daemon)) !== undefined,
    isStillOurDaemon: async (daemon) => {
      const answer = await ask(daemon, RECHECK_TIMEOUT_MS);
      return answer !== undefined && answer !== "no-endpoint";
    },
  };
}
