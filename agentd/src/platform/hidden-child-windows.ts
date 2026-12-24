/**
 * Keeps console windows of started programs off the user's screen on Windows.
 *
 * The Host and its daemons run without a console (`host/process.ts` starts daemons detached), and Windows gives a console program that
 * cannot inherit one a new console: a visible window, on Windows 11 a Windows Terminal. `windowsHide` prevents it, but the default is
 * off, and much of what starts programs in a daemon is not Picky's code (the Pi SDK, its extensions, the user's plugins). So the
 * default changes for the whole process: a start that does not say `windowsHide` gets `true`, whatever its stdio is.
 *
 * The flag hides the first window of a program with windows of its own as well (measured with `winver.exe`). A caller that starts one for
 * the user to see says `windowsHide: false`, which is kept.
 *
 * What a hidden program starts shares its hidden console, so one level is enough. Picky's own starts go through `platform/spawn.ts`,
 * which hides them anyway. A worker thread has its own `child_process` module and needs its own call.
 */
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";

const STARTERS = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"] as const;
type Starter = (...args: unknown[]) => unknown;
type Starters = Record<(typeof STARTERS)[number], Starter>;

const HIDES = Symbol.for("picky.hidesChildWindows");

export interface HiddenChildWindowsSeams {
  platform?: NodeJS.Platform;
  /** The module whose functions are replaced; tests pass a copy. */
  module?: object;
  /** Makes named ESM imports of the module, which are taken when it loads, see the replaced functions. */
  sync?: () => void;
}

/** Call once at the start of a process, before what it loads takes a function out of the module (`promisify(execFile)`). */
export function hideChildWindowsByDefault(seams: HiddenChildWindowsSeams = {}): void {
  if ((seams.platform ?? process.platform) !== "win32") return;
  const starters = (seams.module ?? childProcess) as Starters;
  for (const name of STARTERS) {
    const original = starters[name];
    if (HIDES in original) continue;
    const hiding = function (this: unknown, ...args: unknown[]): unknown {
      return Reflect.apply(original, this, hiddenArguments(args));
    };
    // `promisify(exec)` and `promisify(execFile)` use a function of their own, which calls the original one.
    const promised = (original as { [promisify.custom]?: Starter })[promisify.custom];
    Object.defineProperties(hiding, {
      name: { value: name, configurable: true },
      [HIDES]: { value: true },
      ...(promised ? { [promisify.custom]: { value: (...args: unknown[]) => promised(...hiddenArguments(args)), configurable: true } } : {}),
    });
    starters[name] = hiding;
  }
  (seams.sync ?? syncBuiltinESMExports)();
}

/** `(command, args?, options?, callback?)`, where Node takes `null` and `undefined` for a part that is not there. */
function hiddenArguments(args: readonly unknown[]): unknown[] {
  const [command, ...rest] = args;
  const callback = rest.findIndex((value) => typeof value === "function");
  const callbacks = callback === -1 ? [] : rest.splice(callback);
  const list = Array.isArray(rest[0]) ? [rest.shift()] : [];
  const options = rest.find((value) => value !== undefined && value !== null);
  // Not something Node accepts as options: Node says so itself.
  if (options !== undefined && typeof options !== "object") return [...args];
  const said = options as { windowsHide?: boolean } | undefined;
  return [command, ...list, { ...said, windowsHide: said?.windowsHide ?? true }, ...callbacks];
}
