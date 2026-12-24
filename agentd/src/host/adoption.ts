import type { MaybePromise } from "../platform/process-control.js";
import type { AdoptableEntry, RegistryEntry, RegistryState } from "./registry.js";
import { isAdoptable, registryEntries } from "./registry.js";

/** What a daemon's `hello.instance` reported, or nothing when it could not be read. */
export interface ObservedInstance {
  pid: number;
  mode: "primary" | "child";
  sessionId?: string | undefined;
}

export interface AdoptionProbe {
  pidAlive: boolean;
  /**
   * The live process really is one of our daemons (its command line runs the daemon entry), not an
   * unrelated process that was handed a recycled pid. Only needed for a `terminate` decision.
   */
  isDaemonProcess?: boolean | undefined;
  /** Undefined: not probed (pid gone), unreachable, wrong token, or a daemon that predates `instance`. */
  instance?: ObservedInstance | undefined;
}

export type DropReason = "other-app" | "other-build" | "pid-not-running" | "unverified" | "instance-mismatch";

export type AdoptionDecision =
  | { action: "adopt"; entry: AdoptableEntry }
  /** A daemon that never became ready: no client knows it, so it must not be left running. */
  | { action: "terminate"; entry: RegistryEntry; reason: "never-ready" }
  | { action: "drop"; entry: RegistryEntry; reason: DropReason };

export interface AdoptionContext {
  /** The app pid this Host was launched for (`PICKY_AGENTD_PARENT_PID`). */
  parentPid?: number | undefined;
  /** The app pid recorded with the registry. */
  recordedParentPid?: number | undefined;
  /**
   * Set for a background Host: no app pid binds the daemons to a run, so the build does. Only a daemon recorded with this build id
   * is considered; any other is left alone, whatever its state (`docs/host-background-mode.md`).
   */
  backgroundBuildId?: string | undefined;
  /** How the Host that wrote the registry lived. A background Host takes nothing an app-run Host recorded: those daemons end with that app. */
  recordedHostLifetime?: "app" | "background" | undefined;
}

/**
 * Pure: what to do with one recorded daemon.
 *
 * - adopt: it answered `hello` with an `instance` that matches the entry's pid, mode, and session id.
 * - terminate: it was still starting when the previous Host died (a child with no port, or a primary
 *   with no port or one that never reported ready and does not answer on it) and its process is
 *   verifiably one of our daemons. Nobody knows it, and a second primary must not run on the same
 *   store next to the one this Host starts.
 * - drop: everything else. This decision signals nothing: a pid we cannot verify may belong to
 *   something unrelated by now. A dropped pid that still runs a daemon entry of this support folder
 *   is given a short wait and then stopped before anything new starts (`lingering-daemons.ts`).
 */
export function decideAdoption(entry: RegistryEntry, probe: AdoptionProbe, context: AdoptionContext): AdoptionDecision {
  if (context.backgroundBuildId !== undefined) {
    if (context.recordedHostLifetime !== "background") return { action: "drop", entry, reason: "other-app" };
    if (entry.buildId !== context.backgroundBuildId) return { action: "drop", entry, reason: "other-build" };
  } else if (context.parentPid !== context.recordedParentPid) {
    return { action: "drop", entry, reason: "other-app" };
  }
  if (!probe.pidAlive) return { action: "drop", entry, reason: "pid-not-running" };
  if (!isAdoptable(entry)) {
    return probe.isDaemonProcess ? { action: "terminate", entry, reason: "never-ready" } : { action: "drop", entry, reason: "unverified" };
  }
  if (!probe.instance) {
    return entry.role === "primary" && !entry.ready && probe.isDaemonProcess
      ? { action: "terminate", entry, reason: "never-ready" }
      : { action: "drop", entry, reason: "unverified" };
  }
  const expectedMode = entry.role === "primary" ? "primary" : "child";
  const matches = probe.instance.pid === entry.pid
    && probe.instance.mode === expectedMode
    && (entry.role === "primary" || probe.instance.sessionId === entry.sessionId);
  return matches ? { action: "adopt", entry } : { action: "drop", entry, reason: "instance-mismatch" };
}

export interface AdoptionEffects {
  isPidAlive: (pid: number) => boolean;
  /** Connects with the shared token and reads `hello`; resolves undefined on any failure. */
  probeInstance: (entry: AdoptableEntry) => Promise<ObservedInstance | undefined>;
  /** Whether the process behind this pid runs the daemon entry. */
  isDaemonProcess: (entry: RegistryEntry) => MaybePromise<boolean>;
}

/** Probes every recorded entry (skipping dead pids) and decides each one. */
export async function planAdoption(
  state: RegistryState,
  context: { parentPid?: number | undefined; backgroundBuildId?: string | undefined },
  effects: AdoptionEffects,
): Promise<AdoptionDecision[]> {
  const decisions = registryEntries(state).map(async (entry) => {
    const decisionContext: AdoptionContext = { parentPid: context.parentPid, recordedParentPid: state.parentPid, backgroundBuildId: context.backgroundBuildId, recordedHostLifetime: state.hostLifetime };
    // Not worth a connection when the answer is already no.
    if (isOtherOwner(entry, decisionContext)) {
      return decideAdoption(entry, { pidAlive: false }, decisionContext);
    }
    const pidAlive = effects.isPidAlive(entry.pid);
    if (!pidAlive) return decideAdoption(entry, { pidAlive }, decisionContext);
    const instance = isAdoptable(entry) ? await effects.probeInstance(entry) : undefined;
    // Only a daemon that never became ready can be terminated, so only then is the check needed.
    const mayTerminate = !isAdoptable(entry) || (entry.role === "primary" && !entry.ready && !instance);
    const isDaemonProcess = mayTerminate ? await effects.isDaemonProcess(entry) : undefined;
    return decideAdoption(entry, { pidAlive, instance, isDaemonProcess }, decisionContext);
  });
  return Promise.all(decisions);
}

function isOtherOwner(entry: RegistryEntry, context: AdoptionContext): boolean {
  return context.backgroundBuildId !== undefined
    ? context.recordedHostLifetime !== "background" || entry.buildId !== context.backgroundBuildId
    : context.parentPid !== context.recordedParentPid;
}
