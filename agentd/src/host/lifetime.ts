import { randomBytes } from "node:crypto";
import { chmodSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import path from "node:path";
import { z } from "zod";
import { isReservedPortError } from "../platform/loopback-port.js";
import { readControlKey, readOrCreateControlKey } from "../platform/control-key.js";
import { identifyProcess, isPidAlive, ownControlId, runsHostEntry, usesPipes, type ControlledProcess, type MaybePromise, type ProcessControlSeams } from "../platform/process-control.js";
import { folderKey } from "../platform/paths.js";
import { keepDirectoryPrivate } from "../platform/private-directory.js";
import { REGISTRY_DIRECTORY } from "./registry.js";

/**
 * How long the Host lives (docs/host-background-mode.md). `app`, the default: the app starts the Host as its child, and the Host and
 * its daemons end with the app (`PICKY_AGENTD_PARENT_PID`). `background`: the Host watches no app; launchd or a detached start runs it,
 * the app is one client among others, and the Host ends only when it is told to (`stopHost`, `retireHost`) or fails.
 */
export type HostLifetime = "app" | "background";

export const HOST_LIFETIME_ENV = "PICKY_HOST_LIFETIME";

/**
 * Set by a background Host on every daemon it starts, instead of `PICKY_AGENTD_PARENT_PID`: the daemon does not end with that pid, it
 * starts its orphan clock when the pid is gone and no Host is linked to it (`application/orphan-exit.ts`).
 */
export const HOST_PID_ENV = "PICKY_AGENTD_HOST_PID";

/** Set by a background Host on every daemon it starts: the Host's build, which the daemon's orphan rule compares a new Host against. */
export const HOST_BUILD_ID_ENV = "PICKY_AGENTD_BUILD_ID";

/** Only the exact word turns background on; anything else, or nothing, is the app's lifetime. */
export function parseHostLifetime(raw: string | undefined): HostLifetime {
  return raw?.trim() === "background" ? "background" : "app";
}

// MARK: Build id

/**
 * The build id of a source run (tsx), which has no `build-info.json`. The packaging script writes the release's id into the bundled
 * agentd and the app's Info.plist (`PickyBuildId`); `scripts/build.mjs` writes a `dev-` id for a local compile.
 */
export const DEV_BUILD_ID = "dev";
export const BUILD_INFO_FILE = "build-info.json";

const BuildInfoSchema = z.object({
  buildId: z.string().trim().min(1).max(200),
  appVersion: z.string().trim().min(1).max(100).optional(),
});
export type BuildInfo = z.infer<typeof BuildInfoSchema>;

/**
 * `<distRoot>/build-info.json`, where `distRoot` is the folder `index.js` (or `index.ts` under tsx) is in. A missing or unreadable file
 * is a source run: `dev`. Two builds are compatible only when their ids are equal as strings.
 */
export function readBuildInfo(distRoot: string): BuildInfo {
  try {
    const parsed = BuildInfoSchema.safeParse(JSON.parse(readFileSync(path.join(distRoot, BUILD_INFO_FILE), "utf8")));
    if (parsed.success) return parsed.data;
  } catch {
    // A source run, or a damaged file: either way not a release build.
  }
  return { buildId: DEV_BUILD_ID };
}

// MARK: Token

export const HOST_TOKEN_FILE = "host-token";

export function hostTokenPath(appSupportDir: string): string {
  return path.join(appSupportDir, REGISTRY_DIRECTORY, HOST_TOKEN_FILE);
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,}$/;

/**
 * A background Host's own token: `<appSupportDir>/Host/host-token`, mode 0600. Made once and read again by every later Host, so a Host
 * that restarted still shares the token of the daemons it adopts. A file that does not hold a usable token is replaced.
 */
export function readOrCreateHostToken(appSupportDir: string): string {
  const file = hostTokenPath(appSupportDir);
  prepareHostDirectory(appSupportDir);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const existing = readTrimmed(file);
    if (existing !== undefined && TOKEN_PATTERN.test(existing)) {
      chmodSync(file, 0o600);
      return existing;
    }
    if (existing !== undefined) rmSync(file, { force: true });
    const token = randomBytes(32).toString("base64url");
    try {
      // Exclusive: when two Hosts start at once, the second reads the first one's token on its next round.
      writeFileSync(file, `${token}\n`, { flag: "wx", mode: 0o600 });
      return token;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error("The Host token file could not be created.");
}

// MARK: One Host per support folder

export const HOST_PID_FILE = "host.pid";

export function hostPidPath(appSupportDir: string): string {
  return path.join(appSupportDir, REGISTRY_DIRECTORY, HOST_PID_FILE);
}

export type HostLock =
  | { acquired: true; release: () => void }
  /** Another Host runs for this support folder: this one opens nothing and exits (0 in the background, 73 in the app's lifetime). */
  | { acquired: false; holderPid: number };

export interface HostLockEffects {
  isPidAlive: (pid: number) => boolean;
  /** Whether the live process behind this pid runs a Host entry (any build's). */
  isHostProcess: (pid: number) => boolean;
}

/**
 * `<appSupportDir>/Host/host.pid`, created exclusively. A file left by a Host that is gone (its pid is not running, or runs something
 * else now) is replaced. The listening port stays the last word: two Hosts that both took a stale file at the same moment still cannot
 * both bind the one port.
 */
export function acquireHostLock(appSupportDir: string, pid: number, effects: HostLockEffects): HostLock {
  const file = hostPidPath(appSupportDir);
  prepareHostDirectory(appSupportDir);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // Written whole under another name first, then linked into place: nobody ever reads a pid file that is still empty.
    const temporary = `${file}.${pid}.tmp`;
    writeFileSync(temporary, `${pid}\n`, { mode: 0o600 });
    try {
      linkSync(temporary, file);
      return { acquired: true, release: () => releaseHostLock(file, pid) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    } finally {
      rmSync(temporary, { force: true });
    }
    const recorded = readTrimmed(file);
    const holderPid = parseHolderPid(recorded);
    if (holderPid !== undefined && holderPid !== pid && effects.isPidAlive(holderPid) && effects.isHostProcess(holderPid)) {
      return { acquired: false, holderPid };
    }
    // Stale. Removed only while it still says what was read, so a Host that took it meanwhile keeps it.
    if (readTrimmed(file) === recorded) rmSync(file, { force: true });
  }
  throw new Error("The Host pid file could not be taken.");
}

// MARK: Telling a Host from another program

/**
 * `<appSupportDir>/Host/host-control.json`, Windows only: the control id (`platform/process-control.ts`) of the Host in `host.pid`.
 * Written by the Host that took the lock, right after it took it, so a record with another pid is one an earlier Host left.
 */
export const HOST_CONTROL_FILE = "host-control.json";

export function hostControlPath(appSupportDir: string): string {
  return path.join(appSupportDir, REGISTRY_DIRECTORY, HOST_CONTROL_FILE);
}

const HostControlSchema = z.object({ pid: z.number().int().positive(), controlId: z.string().min(1) });

/** The control id recorded for the Host with this pid, if there is one. */
export function readHostControlId(appSupportDir: string, pid: number): string | undefined {
  try {
    const parsed = HostControlSchema.safeParse(JSON.parse(readFileSync(hostControlPath(appSupportDir), "utf8")));
    return parsed.success && parsed.data.pid === pid ? parsed.data.controlId : undefined;
  } catch {
    return undefined;
  }
}

/** An earlier Host's file may be held open for a moment (antivirus); without the record no other Host could tell that this one runs. */
async function writeHostControlId(appSupportDir: string, pid: number, controlId: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      writeFileSync(hostControlPath(appSupportDir), `${JSON.stringify({ pid, controlId })}\n`, { mode: 0o600 });
      return;
    } catch (error) {
      if (!BUSY_FILE_ERRORS.has((error as NodeJS.ErrnoException).code) || attempt === PID_FILE_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, PID_FILE_RETRY_MS));
    }
  }
}

/** A support folder's Host as `process-control` is asked about it: on Windows with the control id and the key the folder recorded. */
export function hostOfFolder(appSupportDir: string, pid: number): ControlledProcess {
  return { role: "host", pid, controlId: readHostControlId(appSupportDir, pid), key: readControlKey(appSupportDir) };
}

/**
 * Whether the live process behind `pid` is a Host. POSIX reads its command line. Windows asks it under the control id recorded in this
 * support folder; a Host too busy to answer still holds that name, and one that answers must serve this folder.
 */
export function isHostOfFolder(appSupportDir: string, pid: number, seams: ProcessControlSeams = {}): MaybePromise<boolean> {
  if (!usesPipes(seams)) return runsHostEntry(pid);
  return identifyProcess(hostOfFolder(appSupportDir, pid), seams)
    .then((identity) => (typeof identity === "object" ? identity.supportDir !== undefined && folderKey(identity.supportDir, seams.platform) === folderKey(appSupportDir, seams.platform) : identity === "unanswered"));
}

/** `HostLockEffects` where telling a Host from another program means asking it. */
export interface HostEndpointEffects {
  isPidAlive: (pid: number) => boolean;
  isHostProcess: (pid: number) => MaybePromise<boolean>;
}

const PID_FILE_ATTEMPTS = 20;
const PID_FILE_RETRY_MS = 50;
/** Rounds a pid file with no pid in it is taken for one that is just being written; after them, for one a crash left. */
const EMPTY_PID_FILE_ROUNDS = 5;
/** Rounds a live pid in the file may have no control record yet. */
const CONTROL_RECORD_ROUNDS = 10;
/** What Windows answers for a file another process has open or is deleting. */
const BUSY_FILE_ERRORS: ReadonlySet<string | undefined> = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * `acquireHostLock` for Windows (audit HP-05, HP-10): hard links do not exist on every file system there, so the file is created
 * exclusively under its own name, and may be read while it is still empty. The holder is asked through its control endpoint, which a
 * Host opens before it comes here.
 */
export async function acquireHostLockExclusively(appSupportDir: string, pid: number, effects: HostEndpointEffects, controlId?: string): Promise<HostLock> {
  const file = hostPidPath(appSupportDir);
  prepareHostDirectory(appSupportDir);
  let emptyRounds = 0;
  for (let attempt = 1; attempt <= PID_FILE_ATTEMPTS; attempt += 1) {
    if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, PID_FILE_RETRY_MS));
    const lastAttempt = attempt === PID_FILE_ATTEMPTS;
    const created = createPidFile(file, pid, lastAttempt);
    if (created === "created") {
      const release = (): void => releaseHostLock(file, pid);
      if (controlId !== undefined) await writeHostControlId(appSupportDir, pid, controlId).catch((error: unknown) => { release(); throw error; });
      return { acquired: true, release };
    }
    if (created === "busy") continue;
    const read = readPidFile(file);
    // It may be the file of a Host that runs: neither taken over nor removed.
    if (read.state === "unreadable" && lastAttempt) throw read.error;
    if (read.state !== "read") continue;
    const holderPid = parseHolderPid(read.text);
    if (holderPid === undefined && (emptyRounds += 1) < EMPTY_PID_FILE_ROUNDS) continue;
    if (holderPid !== undefined && holderPid !== pid && effects.isPidAlive(holderPid) && (await effects.isHostProcess(holderPid))) {
      return { acquired: false, holderPid };
    }
    removeStalePidFile(file, read.text);
  }
  throw new Error("The Host pid file could not be taken.");
}

/** Takes the support folder for this Host the way the platform allows. */
export function takeHostLock(appSupportDir: string, pid: number, seams: ProcessControlSeams = {}): MaybePromise<HostLock> {
  if (!usesPipes(seams)) return acquireHostLock(appSupportDir, pid, { isPidAlive, isHostProcess: runsHostEntry });
  return takeHostLockWithEndpoint(appSupportDir, pid, seams);
}

async function takeHostLockWithEndpoint(appSupportDir: string, pid: number, seams: ProcessControlSeams): Promise<HostLock> {
  // Before the key is in it. The Host makes the folder private itself first; this covers every other caller, and costs nothing then.
  mkdirSync(appSupportDir, { recursive: true, mode: 0o700 });
  await keepDirectoryPrivate(appSupportDir).catch(() => {});
  readOrCreateControlKey(appSupportDir);
  // Listening before it can be found: whoever reads the record can ask at once.
  const controlId = await ownControlId();
  const isHostProcess = async (holder: number): Promise<boolean> => {
    // A Host that has just taken the lock writes its record next.
    for (let round = 0; round < CONTROL_RECORD_ROUNDS && readHostControlId(appSupportDir, holder) === undefined && isPidAlive(holder); round += 1) await new Promise((resolve) => setTimeout(resolve, PID_FILE_RETRY_MS));
    return isHostOfFolder(appSupportDir, holder, seams);
  };
  return acquireHostLockExclusively(appSupportDir, pid, { isPidAlive, isHostProcess }, controlId);
}

/** `reserved`: nothing listens, but Windows keeps the port for itself (Hyper-V, WSL, and Docker reserve ranges), so no Host can. */
export type PortProbe = { free: true } | { free: false; reason: "in-use" | "reserved" };

/**
 * Whether nothing listens on 127.0.0.1:`port` now, checked by binding it for a moment. Every Host asks before it opens the
 * database: the port may be held by a Host that takes no pid file (one the app started, or another build's), and a Host that will
 * fail to bind must not change that Host's state first. Port 0 is always free. On Windows a bind that is refused
 * (`EACCES`) names a reserved port (audit HP-11); elsewhere it is left to the real listen, as every other error is.
 */
export function probePort(port: number, platform: NodeJS.Platform = process.platform, openServer: () => Server = () => createServer()): Promise<PortProbe> {
  if (port === 0) return Promise.resolve({ free: true });
  return new Promise((resolve) => {
    const probe = openServer();
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") resolve({ free: false, reason: "in-use" });
      else if (isReservedPortError(error, platform)) resolve({ free: false, reason: "reserved" });
      else resolve({ free: true });
    });
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve({ free: true })));
  });
}

function createPidFile(file: string, pid: number, lastAttempt: boolean): "created" | "exists" | "busy" {
  try {
    writeFileSync(file, `${pid}\n`, { flag: "wx", mode: 0o600 });
    return "created";
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EEXIST") return "exists";
    if (!BUSY_FILE_ERRORS.has(code) || lastAttempt) throw error;
    return "busy";
  }
}

/** Removed only while it still says what was read, so a Host that took it meanwhile keeps it. */
function removeStalePidFile(file: string, text: string): void {
  try {
    const again = readPidFile(file);
    if (again.state === "read" && again.text === text) rmSync(file, { force: true });
  } catch (error) {
    if (!BUSY_FILE_ERRORS.has((error as NodeJS.ErrnoException).code)) throw error;
  }
}

type PidFileRead = { state: "read"; text: string } | { state: "missing" } | { state: "unreadable"; error: unknown };

/** Tells an empty file from a missing one and from one another program keeps shut for a moment. */
function readPidFile(file: string): PidFileRead {
  try {
    return { state: "read", text: readFileSync(file, "utf8").trim() };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { state: "missing" } : { state: "unreadable", error };
  }
}

function parseHolderPid(recorded: string | undefined): number | undefined {
  return recorded !== undefined && /^[0-9]+$/.test(recorded) ? Number(recorded) : undefined;
}

function releaseHostLock(file: string, pid: number): void {
  try {
    if (readTrimmed(file) !== String(pid)) return;
    // The record first: a Host that finds the file gone writes its own.
    if (readHostControlId(path.dirname(path.dirname(file)), pid) !== undefined) rmSync(path.join(path.dirname(file), HOST_CONTROL_FILE), { force: true });
    rmSync(file, { force: true });
  } catch {
    // Gone already.
  }
}

function prepareHostDirectory(appSupportDir: string): void {
  const directory = path.join(appSupportDir, REGISTRY_DIRECTORY);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
}

function readTrimmed(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return undefined;
  }
}

// MARK: Another Host holds the folder

/**
 * The exit code of an app-lifetime Host that found another Host holding its support folder (its `host.pid`, or the port with a live Host
 * named in the connection file). It opened nothing. A port held by anything else stays the old `EADDRINUSE` failure (exit 1). The app reads it, with the stderr line below, as "another Picky Host is already running", not as a crash. A background Host in
 * the same case exits with 0 instead, so launchd does not start it again.
 */
export const HOST_ALREADY_RUNNING_EXIT_CODE = 73;
/** The first word of the one stderr line such a Host writes, followed by a space and a JSON `HostHolder`. */
export const HOST_ALREADY_RUNNING_MARKER = "picky-host-already-running";

/** What is known of the Host that holds the folder. Lifetime and build come from its connection file when it is that Host's. */
export interface HostHolder {
  /** Unknown when only the port said so; an app-lifetime Host then reports a plain port conflict instead of the marker. */
  pid?: number;
  lifetime?: HostLifetime;
  /** Set for a background holder. */
  buildId?: string;
}

export function formatHostAlreadyRunningLine(holder: HostHolder): string {
  return `${HOST_ALREADY_RUNNING_MARKER} ${JSON.stringify(holder)}`;
}

/** The holder a marker line names, or undefined for any other line. */
export function parseHostAlreadyRunningLine(line: string): HostHolder | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith(`${HOST_ALREADY_RUNNING_MARKER} `)) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed.slice(HOST_ALREADY_RUNNING_MARKER.length + 1));
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const { pid, lifetime, buildId } = parsed as Record<string, unknown>;
    return {
      ...(typeof pid === "number" ? { pid } : {}),
      ...(lifetime === "app" || lifetime === "background" ? { lifetime } : {}),
      ...(typeof buildId === "string" ? { buildId } : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * The holder as far as the folder tells: its pid, and from `agentd-connection.json` its lifetime and, for a background Host, its build.
 * The file counts only when it names that pid (or, with no pid known, a live Host process): a file an earlier Host left says nothing.
 */
export function describeHostHolder(appSupportDir: string, holderPid: number | undefined, effects: HostLockEffects): HostHolder {
  const recorded = readConnectionHolder(appSupportDir);
  const fileIsHolders = recorded?.pid !== undefined
    && (holderPid !== undefined ? recorded.pid === holderPid : effects.isPidAlive(recorded.pid) && effects.isHostProcess(recorded.pid));
  if (!fileIsHolders) return holderPid !== undefined ? { pid: holderPid } : {};
  const { lifetime, buildId } = recorded;
  return { pid: recorded.pid, ...(lifetime ? { lifetime } : {}), ...(lifetime === "background" && buildId ? { buildId } : {}) };
}

/** `describeHostHolder` where the process the file names may have to be asked. */
export async function findHostHolder(appSupportDir: string, holderPid: number | undefined, effects: HostEndpointEffects): Promise<HostHolder> {
  const recordedPid = holderPid === undefined ? readConnectionHolder(appSupportDir)?.pid : undefined;
  const isHost = recordedPid !== undefined && effects.isPidAlive(recordedPid) && (await effects.isHostProcess(recordedPid));
  return describeHostHolder(appSupportDir, holderPid, { isPidAlive: effects.isPidAlive, isHostProcess: (pid) => isHost && pid === recordedPid });
}

function readConnectionHolder(appSupportDir: string): (HostHolder & { pid: number }) | undefined {
  try {
    const file = JSON.parse(readFileSync(path.join(appSupportDir, "agentd-connection.json"), "utf8")) as { pid?: unknown; hostLifetime?: unknown; hostBuildId?: unknown };
    if (typeof file.pid !== "number") return undefined;
    const lifetime = file.hostLifetime === "background" || file.hostLifetime === "app" ? file.hostLifetime : undefined;
    return { pid: file.pid, ...(lifetime ? { lifetime } : {}), ...(typeof file.hostBuildId === "string" ? { buildId: file.hostBuildId } : {}) };
  } catch {
    return undefined;
  }
}
