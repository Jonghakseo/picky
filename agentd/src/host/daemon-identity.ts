import path from "node:path";
import { identifyProcess, usesPipes, type MaybePromise, type ProcessControlSeams, type ProcessIdentity } from "../platform/process-control.js";
import { runsOurDaemonEntry } from "./lingering-daemons.js";
import { isDaemonProcess, isPidAlive, processCommand } from "./process.js";

/** Whether a recorded pid still is what the registry says, before the Host stops the process behind it. Synchronous on POSIX. */
export interface DaemonIdentity {
  /** It runs this Host's own daemon entry (`AdoptionEffects.isDaemonProcess`). */
  isDaemonProcess: (pid: number) => MaybePromise<boolean>;
  /** It runs a daemon entry of this support folder, of any build (`LingeringEffects.isOurDaemon`). */
  isOurDaemon: (pid: number) => MaybePromise<boolean>;
}

/** How long a live process with no endpoint may still be a daemon that is only starting; `ps` had the same bound. */
const STARTING_WAIT_MS = 3_000;
const STARTING_POLL_MS = 100;

/**
 * POSIX reads the command line. On Windows the process says itself which entry it runs and for which support folder (audit HP-06,
 * HP-07); one that has an endpoint and does not answer is not verified, and is left alone.
 */
export function daemonIdentity(places: { daemonEntry: string; supportDir: string }, seams: ProcessControlSeams & { startingWaitMs?: number } = {}): DaemonIdentity {
  if (!usesPipes(seams)) {
    return {
      isDaemonProcess: (pid) => isDaemonProcess(pid, places.daemonEntry),
      isOurDaemon: (pid) => {
        const command = processCommand(pid);
        return command !== undefined && runsOurDaemonEntry(command, places);
      },
    };
  }
  const servesFolder = (identity: ProcessIdentity | "no-endpoint" | "unanswered"): identity is ProcessIdentity =>
    typeof identity === "object" && identity.supportDir !== undefined && sameWindowsPath(identity.supportDir, places.supportDir);
  return {
    // Asked about daemons that never became ready: Node may not have come as far as the endpoint yet.
    isDaemonProcess: async (pid) => {
      const deadline = Date.now() + (seams.startingWaitMs ?? STARTING_WAIT_MS);
      let identity = await identifyProcess("daemon", pid, seams);
      while (identity === "no-endpoint" && isPidAlive(pid) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, STARTING_POLL_MS));
        identity = await identifyProcess("daemon", pid, seams);
      }
      return servesFolder(identity) && sameWindowsPath(identity.entryPath, places.daemonEntry);
    },
    isOurDaemon: async (pid) => servesFolder(await identifyProcess("daemon", pid, seams)),
  };
}

function sameWindowsPath(left: string, right: string): boolean {
  const normalized = (value: string): string => path.win32.normalize(value).replace(/\\+$/, "").toLowerCase();
  return normalized(left) === normalized(right);
}
