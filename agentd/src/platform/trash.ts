/**
 * Moves a file to the user's trash: the Trash on macOS, the Recycle Bin on Windows. Answers false when the file is still where it was,
 * and never deletes one for good instead.
 *
 * macOS: `NSFileManager.trashItem`, what the Mac app calls, through `osascript`. It asks for no permission, unlike telling Finder to do
 * it, and `/usr/bin/trash` is not there before macOS 15.
 *
 * Windows: `FileSystem.DeleteFile` of .NET through Windows PowerShell. A network or removable drive has no Recycle Bin and Windows
 * would delete the file for good there, so only a file on a fixed drive is moved.
 */
import { lstat } from "node:fs/promises";
import path from "node:path";
import { copyEnvironment } from "./env.js";
import { execFile, windowsSystemProgram } from "./spawn.js";

/** Runs a program to its end; false when it failed or took too long. */
export type TrashCommandRunner = (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<boolean>;

export interface MoveToTrashOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  run?: TrashCommandRunner;
  /** Whether something is at the path. */
  exists?: (file: string) => Promise<boolean>;
}

const TIMEOUT_MS = 30_000;
/** The path goes to PowerShell in the environment, where no character of it can be read as code. */
const PATH_VARIABLE = "PICKY_TRASH_PATH";

const MAC_SCRIPT = `function run([file]) {
  ObjC.import("Foundation");
  if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(file), null, null)) throw new Error("not moved");
}`;
const WINDOWS_SCRIPT = `$ErrorActionPreference = 'Stop'
$file = $env:${PATH_VARIABLE}
$root = [IO.Path]::GetPathRoot($file)
if ($root.StartsWith('\\\\') -or ([IO.DriveInfo]$root).DriveType -ne 'Fixed') { exit 3 }
Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($file, 'OnlyErrorDialogs', 'SendToRecycleBin')`;

export async function moveToTrash(file: string, options: MoveToTrashOptions = {}): Promise<boolean> {
  const { platform = process.platform, env = process.env, run = runCommand, exists = isThere } = options;
  if (!(platform === "win32" ? path.win32 : path.posix).isAbsolute(file) || !(await exists(file))) return false;
  if (platform === "darwin") {
    if (!(await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", MAC_SCRIPT, file], env))) return false;
  } else if (platform === "win32") {
    const childEnv = copyEnvironment(env, "win32");
    // Set by PowerShell 7 for its children, it makes Windows PowerShell load modules it cannot run.
    for (const key of Object.keys(childEnv)) if (key.toUpperCase() === "PSMODULEPATH") Reflect.deleteProperty(childEnv, key);
    childEnv[PATH_VARIABLE] = path.win32.normalize(file);
    const program = windowsSystemProgram("WindowsPowerShell\\v1.0\\powershell.exe", env);
    if (!(await run(program, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(WINDOWS_SCRIPT, "utf16le").toString("base64")], childEnv))) return false;
  } else {
    return false;
  }
  return !(await exists(file));
}

const isThere = (file: string): Promise<boolean> => lstat(file).then(() => true, () => false);

function runCommand(file: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(file, [...args], { env, timeout: TIMEOUT_MS, windowsHide: true }, (error) => resolve(error === null));
  });
}
