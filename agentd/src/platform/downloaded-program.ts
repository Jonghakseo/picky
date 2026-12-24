/**
 * What it takes to accept a downloaded program: unpacking its zip, and on Windows reading its Authenticode signature, with programs the
 * system has. The caller runs the commands and decides which signer it wants.
 */
import { copyEnvironment, setEnvironmentValue } from "./env.js";
import { windowsSystemProgram } from "./spawn.js";

/**
 * Unpacks a zip into an existing folder: `ditto` on macOS, and on Windows its own `tar` (bsdtar), which reads zips; a `tar` on `PATH` may be
 * Git's, which does not.
 */
export function unzipCommand(zip: string, destination: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { command: string; args: string[] } {
  return platform === "win32"
    ? { command: windowsSystemProgram("tar.exe", env), args: ["-xf", zip, "-C", destination] }
    : { command: "/usr/bin/ditto", args: ["-x", "-k", zip, destination] };
}

/** Whether programs are signed the Windows way; `codesign` checks them on macOS. */
export function usesAuthenticode(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32";
}

const FILE_VARIABLE = "PICKY_AUTHENTICODE_FILE";

/** Asks Windows PowerShell for the signature of a file; `parseAuthenticode` reads the answer. The path travels in the environment, so it needs no quoting. */
export function authenticodeCommand(file: string, env: NodeJS.ProcessEnv = process.env): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  const childEnv = copyEnvironment(env, "win32");
  // Set by PowerShell 7 for its children, it makes Windows PowerShell load modules it cannot run.
  setEnvironmentValue(childEnv, "PSModulePath", undefined, "win32");
  setEnvironmentValue(childEnv, FILE_VARIABLE, file, "win32");
  // The subject is split by .NET (`Format` puts one part on each line), because a name may hold the comma that separates the parts.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$s = Get-AuthenticodeSignature -LiteralPath $env:${FILE_VARIABLE}`,
    "$subject = $null",
    "if ($s.SignerCertificate) { $subject = $s.SignerCertificate.SubjectName.Format($true) }",
    "$json = ConvertTo-Json -Compress @{ Status = [string]$s.Status; Subject = $subject }",
    "$bytes = [Text.Encoding]::UTF8.GetBytes($json)",
    "$out = [Console]::OpenStandardOutput()",
    "$out.Write($bytes, 0, $bytes.Length)",
    "$out.Flush()",
  ].join("; ");
  return { command: windowsSystemProgram("WindowsPowerShell\\v1.0\\powershell.exe", env), args: ["-NoProfile", "-NonInteractive", "-Command", script], env: childEnv };
}

export interface AuthenticodeSignature {
  /** The file is unchanged since it was signed and the certificate chains to a root this Windows trusts. */
  valid: boolean;
  /** The `O` of the signer's certificate. */
  organization?: string;
}

/** Undefined when the output is not the query's answer. */
export function parseAuthenticode(output: string): AuthenticodeSignature | undefined {
  let answer: { Status?: unknown; Subject?: unknown } | null;
  try {
    answer = JSON.parse(output.trim()) as typeof answer;
  } catch {
    return undefined;
  }
  if (typeof answer?.Status !== "string") return undefined;
  const subject = typeof answer.Subject === "string" ? answer.Subject : "";
  const organizations = subject.split(/\r?\n/).filter((line) => line.startsWith("O=")).map((line) => line.slice(2).replace(/^"(.*)"$/, "$1"));
  return { valid: answer.Status === "Valid", ...(organizations.length === 1 ? { organization: organizations[0] as string } : {}) };
}
