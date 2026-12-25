/**
 * Secrets on Windows: one file per secret in `<support folder>\Secrets`, encrypted by DPAPI for the signed-in user
 * (`ProtectedData`, scope CurrentUser) through the Windows PowerShell that is part of the system. Not the Credential Manager: it caps a
 * value at 2,560 bytes, and a token record may be larger.
 *
 * What this protects against:
 * - a copy of the file (a backup, a sync folder, a stolen disk) and other users of the PC, administrators' file access included: the key
 *   comes from the user's Windows sign-in and never lies next to the data;
 * - a listing of processes and the logs: the secret and its encrypted form go through stdin and stdout only, and an error names the exit
 *   code, never what PowerShell printed.
 *
 * What it does not: a program that runs as the same user can ask DPAPI too. macOS asks the user before another program reads a Keychain
 * item; Windows has no such question. The service and account go into DPAPI's additional entropy, which ties a file to its name (one
 * secret's file cannot be put in another's place) and is not a second key. A password reset by an administrator, instead of a change by
 * the user, makes the files unreadable; the read then fails, and the user signs in again.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "./atomic-file.js";
import { windowsPowerShellCommand } from "./powershell.js";
import { spawn } from "./spawn.js";

const POWERSHELL_TIMEOUT_MS = 30_000;

/** Runs a script with `input` on stdin and gives its stdout. */
export type SecretScriptRunner = (script: string, input: string) => Promise<string>;

export interface WindowsSecretStoreOptions {
  /** `<support folder>\Secrets`. Made on the first write. */
  directory: string;
  run?: SecretScriptRunner;
}

export class WindowsSecretStore {
  private readonly file: string;
  private readonly run: SecretScriptRunner;

  constructor(private readonly location: { service: string; account: string }, options: WindowsSecretStoreOptions) {
    // Both become part of a file name and of a script.
    for (const part of [location.service, location.account]) {
      if (!/^[A-Za-z0-9._-]+$/.test(part)) throw new Error("Secret service and account must be plain words");
    }
    this.file = path.join(options.directory, `${location.service}.${location.account}.dpapi`);
    this.run = options.run ?? runSecretScript;
  }

  async read(): Promise<string | undefined> {
    let stored: string;
    try {
      stored = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    return Buffer.from(base64Of(await this.run(this.script("Unprotect"), stored.trim()), "read"), "base64").toString("utf8");
  }

  async write(secret: string): Promise<void> {
    const sealed = base64Of(await this.run(this.script("Protect"), Buffer.from(secret, "utf8").toString("base64")), "write");
    if (sealed === "") throw new Error("Secret write failed: Windows gave no data");
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    await writeFileAtomic(this.file, `${sealed}\n`, { temporaryPath: `${this.file}.${process.pid}.${randomUUID()}.tmp`, mode: 0o600 });
  }

  /** Changes whenever anybody replaced the file; asking for it starts no PowerShell. */
  async stamp(): Promise<string> {
    try {
      const { ino, size, mtimeNs, ctimeNs } = await stat(this.file, { bigint: true });
      return [ino, size, mtimeNs, ctimeNs].join(":");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "none";
      throw error;
    }
  }

  /** Removes the secret. Succeeds when there was none. */
  async delete(): Promise<void> {
    await rm(this.file, { force: true, maxRetries: 5, retryDelay: 50 });
  }

  private script(operation: "Protect" | "Unprotect"): string {
    return [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.Security",
      "$data = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())",
      `$entropy = [Text.Encoding]::UTF8.GetBytes('${this.location.service}/${this.location.account}')`,
      `[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${operation}($data, $entropy, 'CurrentUser')))`,
    ].join("; ");
  }
}

function base64Of(output: string, action: string): string {
  const text = output.trim();
  if (!/^[A-Za-z0-9+/=]*$/.test(text)) throw new Error(`Secret ${action} failed: Windows gave an unexpected answer`);
  return text;
}

export function runSecretScript(script: string, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const { command, args, env } = windowsPowerShellCommand(script);
    const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "ignore"] });
    let stdout = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("Windows did not answer the request for a secret in time")); }, POWERSHELL_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("latin1"); });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`Windows could not encrypt or decrypt a secret (exit ${code})`));
    });
    child.stdin.on("error", () => { /* the exit code reports the failure */ });
    child.stdin.end(input);
  });
}
