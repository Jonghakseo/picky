/**
 * Where agentd keeps secrets that must be encrypted at rest (docs/connectors.md, "Token storage").
 *
 * macOS keeps them in the login Keychain through the `security` CLI. Windows keeps them in files
 * encrypted by DPAPI (`windows-secret-store.ts`, with its threat model). Other platforms have no
 * adapter yet: `createSecretStore` throws on them, so a connector that needs a secret reports
 * itself unavailable instead of writing a plain file.
 *
 * macOS: the secret never appears in argv. `security add-generic-password -w <secret>` would put it in
 * the process list, and `-w` without a value reads from a terminal. The write goes through
 * `security -i`, which reads its command line from stdin; the payload is base64url, so it is one
 * unquoted word. Reads use `find-generic-password -w`, which prints the secret on stdout.
 *
 * Limits found by measurement: `security -i` truncates a command line a little past 4 KB, so a
 * secret that encodes to more than `MAX_ENCODED_SECRET_LENGTH` is refused instead of stored cut
 * short. A token record is well under 2 KB. `security` also echoes a rejected command line on
 * stderr, so a write failure never quotes stderr: it could contain the secret.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { defaultPickyAppSupportDir } from "./app-support-dir.js";
import { WindowsSecretFolder, type SecretFolder } from "./windows-secret-folder.js";
import { WindowsSecretStore } from "./windows-secret-store.js";

export type { SecretFolder } from "./windows-secret-folder.js";

export interface SecretStore {
  read(): Promise<string | undefined>;
  write(secret: string): Promise<void>;
  /** Removes the secret. Succeeds when there was none. */
  delete(): Promise<void>;
  /**
   * Text that changes when the stored secret does, without reading it: what was read may be used again while it is the same. A store
   * that cannot tell (macOS) has none.
   */
  stamp?(): Promise<string>;
}

export interface SecretLocation {
  service: string;
  account: string;
}

/** A store that lives in memory only. For tests, and for runs where no OS store exists. */
export class InMemorySecretStore implements SecretStore {
  constructor(private value?: string) {}
  async read(): Promise<string | undefined> { return this.value; }
  async write(secret: string): Promise<void> { this.value = secret; }
  async delete(): Promise<void> { this.value = undefined; }
}

export class SecretStoreUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretStoreUnavailableError";
  }
}

export function createSecretStore(location: SecretLocation, platform: NodeJS.Platform = process.platform): SecretStore {
  if (platform === "darwin") return new MacKeychainSecretStore(location);
  if (platform === "win32") {
    const supportDir = process.env.PICKY_APP_SUPPORT_DIR?.trim() || defaultPickyAppSupportDir({ platform });
    return new WindowsSecretStore(location, { directory: path.join(supportDir, "Secrets") });
  }
  throw new SecretStoreUnavailableError(`No secret store for ${platform} yet`);
}

/** Where the Host itself keeps many secrets of one service. Undefined where it does not: on macOS the app holds them in its own Keychain item. */
export function openSecretFolder(service: string, supportDir: string, platform: NodeJS.Platform = process.platform): SecretFolder | undefined {
  return platform === "win32" ? new WindowsSecretFolder(service, { directory: path.join(supportDir, "Secrets") }) : undefined;
}

/** `security` exits with 44 when the item does not exist. */
const ITEM_NOT_FOUND_EXIT_CODE = 44;
const SECURITY_TIMEOUT_MS = 15_000;
export const MAX_ENCODED_SECRET_LENGTH = 3_500;

interface SecurityResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export class MacKeychainSecretStore implements SecretStore {
  constructor(private readonly location: SecretLocation, private readonly securityPath = "/usr/bin/security") {
    // The service and account are inserted into a command line read by `security -i`; keep them one word each.
    for (const part of [location.service, location.account]) {
      if (!/^[A-Za-z0-9._-]+$/.test(part)) throw new Error("Keychain service and account must be plain words");
    }
  }

  async read(): Promise<string | undefined> {
    const result = await this.run(["find-generic-password", "-s", this.location.service, "-a", this.location.account, "-w"]);
    if (result.code === ITEM_NOT_FOUND_EXIT_CODE) return undefined;
    if (result.code !== 0) throw new Error(`Keychain read failed (exit ${result.code}): ${firstLine(result.stderr)}`);
    const encoded = result.stdout.trim();
    return encoded === "" ? undefined : Buffer.from(encoded, "base64url").toString("utf8");
  }

  async write(secret: string): Promise<void> {
    const encoded = Buffer.from(secret, "utf8").toString("base64url");
    if (encoded.length > MAX_ENCODED_SECRET_LENGTH) throw new Error("Keychain write refused: the secret is too large for the security CLI");
    const line = `add-generic-password -s ${this.location.service} -a ${this.location.account} -U -w ${encoded}\n`;
    const result = await this.run(["-i"], line);
    // Interactive mode exits 0 whatever its commands did, so a failure only shows in stderr.
    if (result.code !== 0 || result.stderr.trim() !== "") {
      throw new Error(`Keychain write failed (exit ${result.code})`);
    }
  }

  async delete(): Promise<void> {
    const result = await this.run(["delete-generic-password", "-s", this.location.service, "-a", this.location.account]);
    if (result.code !== 0 && result.code !== ITEM_NOT_FOUND_EXIT_CODE) {
      throw new Error(`Keychain delete failed (exit ${result.code}): ${firstLine(result.stderr)}`);
    }
  }

  private run(args: string[], stdin?: string): Promise<SecurityResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.securityPath, args, { stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("Keychain command timed out")); }, SECURITY_TIMEOUT_MS);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
      child.on("error", (error) => { clearTimeout(timer); reject(error); });
      child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
      child.stdin.on("error", () => { /* the exit code reports the failure */ });
      child.stdin.end(stdin ?? "");
    });
  }
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}
