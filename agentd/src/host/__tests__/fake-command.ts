/**
 * A stand-in for a program such as `gh` that a test puts on `PATH`: JavaScript, started by a shell script on POSIX and by a `.cmd` file on
 * Windows, where a script with a shebang is not a program.
 */
import { copyFileSync, linkSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Writes the command `name` into `dir` and returns the file that starts it. `source` is an ES module; `process.argv.slice(2)` holds the arguments. */
export function writeFakeCommand(dir: string, name: string, source: string): string {
  mkdirSync(dir, { recursive: true });
  const module = path.join(dir, `${name}-stand-in.mjs`);
  writeFileSync(module, source);
  if (process.platform === "win32") {
    const file = path.join(dir, `${name}.cmd`);
    writeFileSync(file, `@"${process.execPath}" "${module}" %*\r\n`);
    return file;
  }
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${module}' "$@"\n`, { mode: 0o755 });
  return file;
}

/**
 * Writes a program at exactly `file`, for the places that hold a native program (`gh.exe` in Picky's own folder). On Windows it is Node
 * itself under that name: started with `firstArgument`, it runs the script of that name in the working folder, `cwd`.
 */
export function writeFakeProgram(file: string, source: string, run: { cwd: string; firstArgument: string }): string {
  mkdirSync(path.dirname(file), { recursive: true });
  if (process.platform === "win32") {
    try {
      linkSync(process.execPath, file);
    } catch {
      copyFileSync(process.execPath, file);
    }
    writeFileSync(path.join(run.cwd, `${run.firstArgument}.js`), source);
    return file;
  }
  const module = `${file}-stand-in.mjs`;
  writeFileSync(module, source);
  writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${module}' "$@"\n`, { mode: 0o755 });
  return file;
}

/**
 * Shell functions for scripts that Git's `sh` runs on Windows, where `$$` and `$!` are numbers of its own: `os_pid <pid>` prints the
 * number the system knows the process by. A program just started in the background gets its final number a moment later, hence the wait.
 */
export const OS_PID_FUNCTION = 'os_pid() { if [ -e "/proc/$1/winpid" ]; then sleep 0.5; cat "/proc/$1/winpid"; else echo "$1"; fi; }\n';
