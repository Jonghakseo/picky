/**
 * The folder of commands Picky offers in the user's own terminals, and that folder on the user's `PATH`. Only on Windows: on macOS
 * Picky.app writes `/usr/local/bin/picky`, which every `PATH` has. It is the user's own folder and their own `PATH`, so nothing here asks
 * for an administrator.
 */
import path from "node:path";
import { windowsPowerShellCommand } from "./powershell.js";
import { execFile } from "./spawn.js";

export type UserPathRunner = (command: { command: string; args: string[]; env: NodeJS.ProcessEnv }, input: string) => Promise<void>;

/** One for every Picky of this user, as there is one `picky` command. Undefined on a system where Picky puts none there. */
export function userCommandFolder(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const local = env.LOCALAPPDATA?.trim();
  return platform === "win32" && local && path.win32.isAbsolute(local) ? path.win32.join(local, "Programs", "picky-cli") : undefined;
}

const run: UserPathRunner = ({ command, args, env }, input) => new Promise((resolve, reject) => {
  const child = execFile(command, args, { encoding: "utf8", env, timeout: 30_000 }, (error, _stdout, stderr) => (error ? reject(new Error(stderr.trim() || error.message)) : resolve()));
  child.stdin?.on("error", () => {});
  child.stdin?.end(input);
});

/** Puts the folder at the end of the user's `PATH`, or takes it out. Every other entry stays as it is written. */
export async function setOnUserPath(folder: string, isOn: boolean, runScript: UserPathRunner = run): Promise<void> {
  await runScript(windowsPowerShellCommand(userPathScript(isOn)), Buffer.from(folder, "utf8").toString("base64"));
}

/**
 * The registry and not `[Environment]::GetEnvironmentVariable`, which would write `%USERPROFILE%` back as what it stands for. Removing a
 * variable that does not exist changes nothing and tells the running programs that the environment changed, so a new terminal has it.
 */
function userPathScript(isOn: boolean): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$folder = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()))",
    "$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
    "$old = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
    "$kept = @($old.Split(';') | Where-Object { $_ -ne '' -and [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') -ne $folder.TrimEnd('\\') })",
    ...(isOn ? ["$kept += $folder"] : []),
    "$new = $kept -join ';'",
    "if ($new -ne $old) { $key.SetValue('Path', $new, [Microsoft.Win32.RegistryValueKind]::ExpandString) }",
    "$key.Close()",
    "[Environment]::SetEnvironmentVariable('PICKY_PATH_CHANGED', $null, 'User')",
  ].join("; ");
}
