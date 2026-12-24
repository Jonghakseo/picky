/**
 * Where a child daemon stands while it works for a session (audit items DL-05, DL-06).
 *
 * POSIX: in the session's folder. A folder somebody stands in can still be renamed and deleted there.
 *
 * Windows locks the current folder of every process: while a Pickle's daemon stood in its project, the user could not rename, move, or
 * delete the project, and `git worktree remove` failed. So there the process stands in Picky's support folder, and `process.cwd()`
 * answers with the session's folder instead. Code that asks for the folder is then right without knowing any of this: the Pi SDK,
 * the vendored providers (their files are pinned by hash and cannot be changed), an extension of the user, and `path.resolve`, which
 * asks `process.cwd()` on Windows.
 *
 * What still sees the support folder on Windows: a relative path given straight to `fs`, and a program started without a `cwd`. The
 * agent's tools, `pi.exec`, and the vendored providers pass the session's folder. The Pi SDK does not for a `!command` value in its own
 * configuration (`resolve-config-value.js`), so such a command must not depend on the project it runs for.
 */
import { mkdirSync, statSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { defaultPickyAppSupportDir } from "./app-support-dir.js";
import { pathFor } from "./paths.js";

/** Whether a process keeps its current folder from being deleted, so that a daemon must not stand in a session's folder. */
export function processFolderIsLocked(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32";
}

/**
 * A folder that belongs to no session. The filesystem root on POSIX, where a stray relative write fails. On Windows a normal user may
 * create folders in `C:\`, so it is Picky's support folder.
 */
export function neutralProcessFolder(targetDir: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  const { parse, resolve } = pathFor(platform);
  if (platform !== "win32") return parse(resolve(targetDir)).root;
  return env.PICKY_APP_SUPPORT_DIR?.trim() || defaultPickyAppSupportDir({ platform, env });
}

/** The parts of `process` this uses; tests give their own. */
export interface ProcessFolderHost {
  cwd: () => string;
  chdir: (folder: string) => void;
}

const systemCwd = new WeakMap<ProcessFolderHost, () => string>();

/**
 * Stands in `neutral` (made when it is not there) and lets `process.cwd()` answer `folder`. Throws what `chdir` would throw for a
 * folder that is not there. Code that calls `process.chdir` itself afterwards sees the folder it went to.
 */
export function presentProcessFolder(folder: string, neutral: string, host: ProcessFolderHost = process): void {
  mkdirSync(neutral, { recursive: true });
  if (!statSync(folder).isDirectory()) throw Object.assign(new Error(`ENOTDIR: not a directory, chdir '${folder}'`), { code: "ENOTDIR" });
  host.chdir(neutral);
  const real = systemCwd.get(host) ?? host.cwd.bind(host);
  systemCwd.set(host, real);
  const standing = real();
  host.cwd = () => {
    const current = real();
    return current === standing ? folder : current;
  };
  // For `import { cwd } from "node:process"`.
  if (host === process) syncBuiltinESMExports();
}
