/**
 * The key every Host, daemon, and gateway of one support folder proves itself with on its control endpoint (`process-control.ts`,
 * Windows only): `<support>/Host/control-key`. It belongs to the folder, not to a run: a Host of another build or lifetime reads the same
 * file, so it can stop a daemon an earlier Host left in the way SIGTERM does elsewhere. The first Host creates it, later ones keep it.
 *
 * This file imports Node built-ins only, for the same reason as `process-control.ts`.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const CREATE_ATTEMPTS = 5;

export function controlKeyPath(supportDir: string): string {
  return join(supportDir, "Host", "control-key");
}

/** The folder's key, or undefined without a usable one. Read per request: an endpoint opens before the first Host has made the file. */
export function readControlKey(supportDir: string): string | undefined {
  try {
    const key = readFileSync(controlKeyPath(supportDir), "utf8").trim();
    return KEY_PATTERN.test(key) ? key : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Written the way `Host/host-token` is (exclusive, mode 0600). On Windows the mode says nothing; the support folder's access list protects
 * it, which the Host narrows to the user first (`private-directory.ts`).
 */
export function readOrCreateControlKey(supportDir: string): string {
  const file = controlKeyPath(supportDir);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  for (let attempt = 1; attempt <= CREATE_ATTEMPTS; attempt += 1) {
    const existing = readControlKey(supportDir);
    if (existing !== undefined) {
      chmodSync(file, 0o600);
      return existing;
    }
    const key = randomBytes(32).toString("base64url");
    try {
      writeFileSync(file, `${key}\n`, { flag: "wx", mode: 0o600 });
      return key;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== "EEXIST" && attempt === CREATE_ATTEMPTS) throw error;
      // Another Host is just writing it, or it is held open for a moment. Only a file that stays unusable is replaced.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      if (code === "EEXIST" && attempt === CREATE_ATTEMPTS - 1 && holdsNoKey(file)) rmSync(file, { force: true });
    }
  }
  throw new Error("The control key file could not be created.");
}

/** The file was read and has no key in it. One that cannot be read is left alone: daemons may be using its key. */
function holdsNoKey(file: string): boolean {
  try {
    return !KEY_PATTERN.test(readFileSync(file, "utf8").trim());
  } catch {
    return false;
  }
}
