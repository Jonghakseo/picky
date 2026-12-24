/**
 * How Picky runs a short Windows PowerShell script: always the one that is part of Windows, by its full path and without the user's
 * profile. A script is one `-Command` argument and must hold no double quote, which would have to survive the command line. Data goes in
 * and out through stdin and stdout, never into the script: a process's arguments can be read by every program of the user.
 */
import { copyEnvironment } from "./env.js";
import { windowsSystemProgram } from "./spawn.js";

export interface PowerShellCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export function windowsPowerShellCommand(script: string, processEnv: NodeJS.ProcessEnv = process.env): PowerShellCommand {
  if (script.includes('"')) throw new TypeError("A PowerShell script for the command line cannot contain a double quote");
  const env = copyEnvironment(processEnv, "win32");
  // Set by PowerShell 7 for its children, it makes Windows PowerShell load modules it cannot run. Without it the default is used.
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PSMODULEPATH") Reflect.deleteProperty(env, key);
  return {
    command: windowsSystemProgram("WindowsPowerShell\\v1.0\\powershell.exe", processEnv),
    args: ["-NoProfile", "-NonInteractive", "-Command", script],
    env,
  };
}
