import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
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
  /** Another Host runs for this support folder: this one exits with 0 and touches nothing. */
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
    try {
      writeFileSync(file, `${pid}\n`, { flag: "wx", mode: 0o600 });
      return { acquired: true, release: () => releaseHostLock(file, pid) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const recorded = readTrimmed(file);
    const holderPid = recorded !== undefined && /^[0-9]+$/.test(recorded) ? Number(recorded) : undefined;
    if (holderPid !== undefined && holderPid !== pid && effects.isPidAlive(holderPid) && effects.isHostProcess(holderPid)) {
      return { acquired: false, holderPid };
    }
    // Stale. Removed only while it still says what was read, so a Host that took it meanwhile keeps it.
    if (readTrimmed(file) === recorded) rmSync(file, { force: true });
  }
  throw new Error("The Host pid file could not be taken.");
}

function releaseHostLock(file: string, pid: number): void {
  try {
    if (readTrimmed(file) === String(pid)) rmSync(file, { force: true });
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
