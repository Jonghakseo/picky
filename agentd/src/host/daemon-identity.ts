import { readControlKey } from "../platform/control-key.js";
import { folderKey } from "../platform/paths.js";
import { identifyProcess, usesPipes, type MaybePromise, type ProcessControlSeams, type ProcessIdentity } from "../platform/process-control.js";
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
}

/** How long a live process with no endpoint may still be a daemon that is only starting; `ps` had the same bound. */
const STARTING_WAIT_MS = 3_000;
const STARTING_POLL_MS = 100;

/**
 * POSIX reads the command line. On Windows the process says itself which entry it runs and for which support folder (audit HP-06,
 * HP-07). One that has the pipe the registry names and says nothing is the recorded daemon, hung: leaving it alone would start a second
 * primary on the store it still holds.
 */
export function daemonIdentity(places: { daemonEntry: string; supportDir: string }, seams: ProcessControlSeams & { startingWaitMs?: number; key?: () => string | undefined } = {}): DaemonIdentity {
  if (!usesPipes(seams)) {
    return {
      isDaemonProcess: ({ pid }) => isDaemonProcess(pid, places.daemonEntry),
      isOurDaemon: ({ pid }) => {
        const command = processCommand(pid);
        return command !== undefined && runsOurDaemonEntry(command, places);
      },
    };
  }
  const key = seams.key ?? (() => readControlKey(places.supportDir));
  const same = (left: string, right: string): boolean => folderKey(left, seams.platform) === folderKey(right, seams.platform);
  /** Asks again while a live process has no endpoint: Node may not have come that far yet. */
  const identify = async ({ pid, controlId }: RecordedDaemon): Promise<ProcessIdentity | "hung" | undefined> => {
    const deadline = Date.now() + (seams.startingWaitMs ?? STARTING_WAIT_MS);
    for (;;) {
      const identity = await identifyProcess({ role: "daemon", pid, controlId, key: key() }, seams);
      if (identity === "unanswered") return "hung";
      if (typeof identity === "object") return identity.supportDir !== undefined && same(identity.supportDir, places.supportDir) ? identity : undefined;
      if (identity === "unverified" || controlId === undefined || !isPidAlive(pid) || Date.now() >= deadline) return undefined;
      await new Promise((resolve) => setTimeout(resolve, STARTING_POLL_MS));
    }
  };
  return {
    isDaemonProcess: async (daemon) => {
      const identity = await identify(daemon);
      return identity === "hung" || (identity !== undefined && same(identity.entryPath, places.daemonEntry));
    },
    isOurDaemon: async (daemon) => (await identify(daemon)) !== undefined,
  };
}
