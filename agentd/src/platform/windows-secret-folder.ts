/**
 * Many secrets of one service on Windows: a file for each beside the ones of `windows-secret-store.ts`, encrypted the same way and with
 * the same threat model. Every call starts Windows PowerShell once however many secrets it names, which is what makes an import of some
 * hundred passwords bearable.
 *
 * A secret's file is named by a hash of its name, because names come from clients: any text, any length, and two that differ in case only
 * would be one file. The hash is in DPAPI's additional entropy too, so one secret's file put in another's place does not decrypt. Which
 * secrets there are is read from the folder, without decrypting anything.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "./atomic-file.js";
import { runSecretScript, type SecretScriptRunner } from "./windows-secret-store.js";

export interface SecretFolder {
  /** What is kept under each name. A name nothing is kept under is absent; one whose secret cannot be decrypted has `undefined`. */
  read(names: readonly string[]): Promise<ReadonlyMap<string, string | undefined>>;
  /** Keeps every secret or rejects, and then some may have been kept. Each was decrypted again and found the same before it was written. */
  write(secrets: ReadonlyMap<string, string>): Promise<void>;
  /** Which of the names something is kept under. Decrypts nothing. */
  held(names: readonly string[]): Promise<Set<string>>;
  /** Removes what is kept under any other name, and what an interrupted write left. Gives how many files went. */
  keepOnly(names: readonly string[]): Promise<number>;
}

/** 160 bits: no two names meet, and the path stays far from Windows' limit of 260 characters. */
const HASH_LENGTH = 40;
const FAILED = "-";

export class WindowsSecretFolder implements SecretFolder {
  private readonly directory: string;
  private readonly run: SecretScriptRunner;

  constructor(private readonly service: string, options: { directory: string; run?: SecretScriptRunner }) {
    if (!/^[A-Za-z0-9._-]+$/.test(service)) throw new Error("A secret's service must be a plain word");
    this.directory = options.directory;
    this.run = options.run ?? runSecretScript;
  }

  async read(names: readonly string[]): Promise<ReadonlyMap<string, string | undefined>> {
    const stored = (await Promise.all([...new Set(names)].map(async (name) => ({ name, sealed: await readIfThere(this.fileOf(name)) }))))
      .filter((each): each is { name: string; sealed: string } => each.sealed !== undefined);
    const found = new Map<string, string | undefined>();
    // A damaged file is no base64: it is not handed to the script, whose failure would take the others along.
    const sound = stored.filter(({ sealed }) => isBase64(sealed));
    for (const { name } of stored) found.set(name, undefined);
    const lines = await this.runLines(UNPROTECT, sound.map(({ name, sealed }) => [name, sealed]), "read");
    for (const [index, { name }] of sound.entries()) {
      const line = lines[index]!;
      if (line !== FAILED) found.set(name, Buffer.from(line, "base64").toString("utf8"));
    }
    return found;
  }

  async write(secrets: ReadonlyMap<string, string>): Promise<void> {
    const entries = [...secrets];
    const sealed = await this.runLines(PROTECT, entries.map(([name, secret]) => [name, Buffer.from(secret, "utf8").toString("base64")]), "write");
    if (sealed.some((line) => line === FAILED || line === "")) throw new Error("Secret write failed: Windows gave no data");
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const [index, [name]] of entries.entries()) {
      const file = this.fileOf(name);
      await writeFileAtomic(file, `${sealed[index]!}\n`, { temporaryPath: `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`, mode: 0o600 });
    }
  }

  async held(names: readonly string[]): Promise<Set<string>> {
    const files = new Set(await this.files());
    return new Set(names.filter((name) => files.has(this.fileNameOf(name))));
  }

  async keepOnly(names: readonly string[]): Promise<number> {
    const kept = new Set(names.map((name) => this.fileNameOf(name)));
    const others = (await this.files()).filter((file) => !kept.has(file));
    for (const file of others) await rm(path.join(this.directory, file), { force: true, maxRetries: 5, retryDelay: 50 });
    return others.length;
  }

  private hashOf(name: string): string {
    return createHash("sha256").update(name, "utf8").digest("hex").slice(0, HASH_LENGTH);
  }

  private fileNameOf(name: string): string {
    return `${this.service}.${this.hashOf(name)}.dpapi`;
  }

  private fileOf(name: string): string {
    return path.join(this.directory, this.fileNameOf(name));
  }

  /** This service's files, half-written ones included. */
  private async files(): Promise<string[]> {
    try {
      return (await readdir(this.directory)).filter((file) => file.startsWith(`${this.service}.`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  /** One line in for each secret, one line out for each, in the same order. Everything secret goes through stdin and stdout. */
  private async runLines(script: string, entries: ReadonlyArray<readonly [name: string, data: string]>, action: string): Promise<string[]> {
    if (entries.length === 0) return [];
    const input = entries.map(([name, data]) => `${Buffer.from(`${this.service}/${this.hashOf(name)}`, "utf8").toString("base64")} ${data}\n`).join("");
    const lines = (await this.run(script, input)).trim().split(/\r?\n/);
    // Never the answer itself: it may be a part of a secret.
    if (lines.length !== entries.length || !lines.every((line) => line === FAILED || isBase64(line))) throw new Error(`Secret ${action} failed: Windows gave an unexpected answer`);
    return lines;
  }
}

const isBase64 = (text: string): boolean => /^[A-Za-z0-9+/]+={0,2}$/.test(text);

const DPAPI = "[Security.Cryptography.ProtectedData]";
const forEachLine = (work: string): string => [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Security",
  `foreach ($line in [Console]::In.ReadToEnd().Trim().Split([char]10)) { $parts = $line.Trim().Split(' '); $entropy = [Convert]::FromBase64String($parts[0]); ${work} }`,
].join("; ");

const PROTECT = forEachLine([
  `$sealed = ${DPAPI}::Protect([Convert]::FromBase64String($parts[1]), $entropy, 'CurrentUser')`,
  `if ([Convert]::ToBase64String(${DPAPI}::Unprotect($sealed, $entropy, 'CurrentUser')) -cne $parts[1]) { throw 'changed' }`,
  "[Console]::Out.WriteLine([Convert]::ToBase64String($sealed))",
].join("; "));

const UNPROTECT = forEachLine(
  `try { $open = [Convert]::ToBase64String(${DPAPI}::Unprotect([Convert]::FromBase64String($parts[1]), $entropy, 'CurrentUser')) } catch { $open = '${FAILED}' }; [Console]::Out.WriteLine($open)`,
);

async function readIfThere(file: string): Promise<string | undefined> {
  try {
    return (await readFile(file, "utf8")).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
