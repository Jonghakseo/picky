/**
 * Keeping a folder of Picky's readable by its user only (audit SE-03).
 *
 * On POSIX the callers' 0700 and 0600 modes do that, and this does nothing. Windows ignores those modes: a file gets the access list
 * of its folder. Below the user's profile that list already names only the user, SYSTEM, and Administrators. A support folder anywhere
 * else (`C:\picky-test`, a second drive) usually inherits read access for every user of the PC, so there the inherited list is replaced
 * with those same three, and what is in the folder follows.
 */
import { realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import { isInside } from "./paths.js";
import { execFile, windowsSystemProgram } from "./spawn.js";

const SYSTEM_SID = "S-1-5-18";
const ADMINISTRATORS_SID = "S-1-5-32-544";
const TOOL_TIMEOUT_MS = 10_000;

export interface PrivateDirectoryOptions {
  platform?: NodeJS.Platform;
  /** The signed-in user's profile folder, from the account and not from `USERPROFILE`. */
  profile?: () => string;
  /** Runs a Windows program and gives its stdout. */
  run?: (file: string, args: readonly string[]) => Promise<string>;
  realpath?: (path: string) => Promise<string>;
}

const checked = new Map<string, Promise<void>>();

/** Once per folder and process, and again after a failure. The folder must exist. Rejects when the access list could not be set. */
export function keepDirectoryPrivate(directory: string): Promise<void> {
  let running = checked.get(directory);
  if (!running) {
    running = restrictDirectoryToUser(directory);
    checked.set(directory, running);
    running.catch(() => checked.delete(directory));
  }
  return running;
}

export async function restrictDirectoryToUser(directory: string, options: PrivateDirectoryOptions = {}): Promise<void> {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return;
  const real = options.realpath ?? realpath;
  const profile = (options.profile ?? (() => userInfo().homedir))();
  if (isInside(await real(profile), await real(directory), platform)) return;
  const run = options.run ?? runTool;
  // By SID: account names are localized, and a name can belong to both a PC and a domain.
  const user = /"(S-1-[\d-]+)"\s*$/.exec(await run(windowsSystemProgram("whoami.exe"), ["/user", "/fo", "csv", "/nh"]))?.[1];
  if (!user) throw new Error("whoami did not name the user's SID");
  const grants = [user, SYSTEM_SID, ADMINISTRATORS_SID].map((sid) => `*${sid}:(OI)(CI)F`);
  await run(windowsSystemProgram("icacls.exe"), [directory, "/inheritance:r", "/grant:r", ...grants, "/q"]);
}

function runTool(file: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { encoding: "utf8", timeout: TOOL_TIMEOUT_MS }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}
