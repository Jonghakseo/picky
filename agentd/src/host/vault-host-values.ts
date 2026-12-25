import { readFile } from "node:fs/promises";
import type { VaultItem } from "../domain/vault.js";
import type { LogField } from "../local-log.js";
import { openSecretFolder, type SecretFolder } from "../platform/keychain.js";
import { HiddenText } from "./vault-import-hidden.js";
import { readVaultOtpQr } from "./vault-otp-qr.js";
import type { VaultClient, VaultHostHolder, VaultService, VaultSnapshot, VaultValueField, VaultValuePresence } from "./vault-service.js";
import { parseVaultTotp, vaultTotpCode, vaultTotpLink } from "./vault-totp.js";

/** The Mac app's Keychain service of the same values. */
const VAULT_SECRET_SERVICE = "com.jonghakseo.picky.vault";
/** Values one PowerShell run takes. */
const VALUES_AT_ONCE = 50;
/** After an agent's registration was answered, how long its key waits for the list to show the login's one-time code (`otpEnrollGrace`). */
export const VAULT_OTP_ATTACH_GRACE_MS = 10_000;
/** The longest name the answer to a registration may carry. */
const OTP_NAME_MAX = 200;

/** A value read, `undefined` when none is kept, `unreadable` when one is and cannot be read. */
type Read = HiddenText | undefined | "unreadable";
type Job =
  | { kind: "read"; name: string; done: (read: Read) => void }
  | { kind: "write"; name: string; value: HiddenText; done: (isKept: boolean) => void }
  | { kind: "tidy"; done: () => void };

export interface VaultHostValuesOptions {
  vault: VaultService;
  folder: SecretFolder;
  log?: (event: string, fields?: Record<string, LogField>) => void;
  now?: () => number;
  attachGraceMs?: number;
}

const primaryOf = (item: VaultItem): string => `${item.id}.${item.kind === "login" ? "password" : "token"}`;
const otpOf = (itemId: string): string => `${itemId}.otp`;
const hasOtp = (item: VaultItem | undefined): boolean => item?.kind === "login" && item.otp !== undefined;

/**
 * Who keeps the Vault's values where no Mac app does (Windows): the Host itself, in the system's secret store. It takes the place of the
 * client that registers `vaultValues` and answers as `Picky/Vault/PickyVaultStore.swift` does; while such a client is there, that client
 * is asked and this is not.
 *
 * A value is in this process's memory from the request that brings or needs it to its answer, and is never remembered. In between it is a
 * `HiddenText`, so printing a job shows nothing. The log has item ids, counts, and nothing the store said, which may quote a value.
 *
 * Work is done one group at a time in the order asked for; requests that wait behind each other go together, because each run of the
 * store starts a program. The list of items says which values may be there: any other is removed at the start and when the list shrinks.
 */
export class VaultHostValues implements VaultHostHolder, VaultClient {
  readonly storeName = "Windows' secret store";
  private readonly jobs: Job[] = [];
  private isWorking = false;
  private items: readonly VaultItem[] = [];
  /** The names something is kept under; undefined until the store was looked at. */
  private kept: Set<string> | undefined;
  /** What the list allowed when it was last looked at. */
  private allowed: Set<string> | undefined;
  /** Logins whose key is kept, or about to be, before the list shows their one-time code. */
  private readonly attaching = new Set<string>();

  constructor(private readonly options: VaultHostValuesOptions) {}

  // MARK: The value holder's part

  requestVaultValue(requestId: string, itemId: string, field: VaultValueField): void {
    const answer = (result: { value: string; expiresInSeconds?: number } | { errorCode: "vaultValueMissing" | "vaultKeychainFailed" }): void => {
      this.options.vault.completeValueRequest(this, { requestId, ...result });
    };
    void this.read(field === "otpCode" ? otpOf(itemId) : `${itemId}.${field}`).then((read) => {
      if (read === undefined) return answer({ errorCode: "vaultValueMissing" });
      if (read === "unreadable") return answer({ errorCode: "vaultKeychainFailed" });
      if (field !== "otpCode") return answer({ value: read.reveal() });
      const totp = parseVaultTotp(read.reveal());
      if (typeof totp === "string") return answer({ errorCode: "vaultValueMissing" });
      const { code, secondsLeft } = vaultTotpCode(totp, (this.options.now ?? Date.now)());
      answer({ value: code, expiresInSeconds: secondsLeft });
    });
  }

  storeVaultValue(requestId: string, itemId: string, field: "token" | "password", value: string): void {
    void this.write(`${itemId}.${field}`, value).then((isKept) => {
      this.options.vault.completeValueStore(this, { requestId, ...(isKept ? {} : { errorCode: "vaultKeychainFailed" }) });
    });
  }

  requestVaultOtpEnroll(requestId: string, itemId: string, imagePath: string): void {
    void this.enroll(itemId, imagePath).then((answer) => {
      const isTaken = this.options.vault.completeOtpEnroll(this, { requestId, ...answer });
      if (answer.errorCode !== undefined) return;
      // The Host attaches the code to the login at once, or not at all (the turn was stopped): then the key is nobody's.
      setTimeout(() => this.stopAttaching(itemId), isTaken ? this.options.attachGraceMs ?? VAULT_OTP_ATTACH_GRACE_MS : 0).unref();
    });
  }

  private async enroll(itemId: string, imagePath: string): Promise<{ issuer?: string; account?: string; errorCode?: "vaultOtpNoQr" | "vaultOtpUnsupported" | "vaultKeychainFailed" }> {
    const totp = await readFile(imagePath).then(readVaultOtpQr).catch(() => "noQr" as const);
    if (totp === "noQr") return { errorCode: "vaultOtpNoQr" };
    // A login that has a code, or is getting one, keeps it.
    if (typeof totp === "string" || this.attaching.has(itemId) || hasOtp(this.item(itemId))) return { errorCode: "vaultOtpUnsupported" };
    this.attaching.add(itemId);
    if (!await this.write(otpOf(itemId), vaultTotpLink(totp))) {
      this.stopAttaching(itemId);
      return { errorCode: "vaultKeychainFailed" };
    }
    return { ...(totp.issuer ? { issuer: totp.issuer.slice(0, OTP_NAME_MAX) } : {}), ...(totp.account ? { account: totp.account.slice(0, OTP_NAME_MAX) } : {}) };
  }

  // MARK: What only the Host's own holder does

  async keepOtpKey(itemId: string, link: string, attach: () => void): Promise<boolean> {
    if (this.attaching.has(itemId)) return false;
    this.attaching.add(itemId);
    try {
      if (!await this.write(otpOf(itemId), link)) return false;
      attach();
      return true;
    } finally {
      this.stopAttaching(itemId);
    }
  }

  async readForUser(item: VaultItem): Promise<{ value?: string } | undefined> {
    const read = await this.read(primaryOf(item));
    return read === "unreadable" ? undefined : read ? { value: read.reveal() } : {};
  }

  presence(items: readonly VaultItem[]): VaultValuePresence | undefined {
    const { kept } = this;
    if (!kept) return undefined;
    // A value on its way is not missing.
    const there = new Set(this.jobs.flatMap((job) => (job.kind === "write" ? [job.name] : [])));
    for (const name of [...kept, ...this.writing]) there.add(name);
    return {
      withoutValue: items.filter((item) => !there.has(primaryOf(item))).map(({ id }) => id),
      withoutOtp: items.filter((item) => hasOtp(item) && !there.has(otpOf(item.id))).map(({ id }) => id),
    };
  }

  lookAgain(): Promise<void> {
    return new Promise((done) => { this.enqueue({ kind: "tidy", done }); });
  }

  // MARK: The list

  sendVaultSnapshot({ items }: VaultSnapshot): void {
    this.items = items;
    const allowed = this.allowedNow();
    const isShorter = !this.allowed || [...this.allowed].some((name) => !allowed.has(name));
    this.allowed = allowed;
    if (isShorter) void this.lookAgain();
  }

  private item(itemId: string): VaultItem | undefined {
    return this.items.find(({ id }) => id === itemId);
  }

  private allowedNow(): Set<string> {
    return new Set([...this.items.flatMap((item) => [primaryOf(item), ...(hasOtp(item) ? [otpOf(item.id)] : [])]), ...[...this.attaching].map(otpOf)]);
  }

  /** From here the list alone says whether the login's key stays. */
  private stopAttaching(itemId: string): void {
    this.attaching.delete(itemId);
    if (!hasOtp(this.item(itemId))) void this.lookAgain();
  }

  // MARK: The store

  private writing: readonly string[] = [];

  private read(name: string): Promise<Read> {
    return new Promise((done) => { this.enqueue({ kind: "read", name, done }); });
  }

  private write(name: string, value: string): Promise<boolean> {
    return new Promise((done) => { this.enqueue({ kind: "write", name, value: new HiddenText(value), done }); });
  }

  private enqueue(job: Job): void {
    this.jobs.push(job);
    if (this.isWorking) return;
    this.isWorking = true;
    // Whoever asks for several asks in one stretch: they go together.
    queueMicrotask(() => void this.work());
  }

  private async work(): Promise<void> {
    for (let first = this.jobs[0]; first; first = this.jobs[0]) {
      const { kind } = first;
      const end = this.jobs.findIndex((job) => job.kind !== kind);
      const group = this.jobs.splice(0, Math.min(end < 0 ? this.jobs.length : end, VALUES_AT_ONCE));
      if (kind === "read") await this.readGroup(group as Array<Extract<Job, { kind: "read" }>>);
      else if (kind === "write") await this.writeGroup(group as Array<Extract<Job, { kind: "write" }>>);
      else await this.tidyGroup(group as Array<Extract<Job, { kind: "tidy" }>>);
      try {
        this.options.vault.valuePresenceChanged();
      } catch {
        // The list could not be read. The values that wait are not to wait for it.
        this.log("vault value presence not told", {});
      }
    }
    this.isWorking = false;
  }

  private async readGroup(group: ReadonlyArray<Extract<Job, { kind: "read" }>>): Promise<void> {
    let found: ReadonlyMap<string, string | undefined> | undefined;
    try {
      found = await this.options.folder.read(group.map(({ name }) => name));
    } catch {
      this.log("vault values not read", { values: group.length });
    }
    for (const { name, done } of group) {
      if (!found) { done("unreadable"); continue; }
      const value = found.get(name);
      if (found.has(name) && value === undefined) this.log("vault value cannot be decrypted", { value: name });
      if (!found.has(name)) this.kept?.delete(name);
      done(value ? new HiddenText(value) : found.has(name) ? "unreadable" : undefined);
    }
  }

  private async writeGroup(group: ReadonlyArray<Extract<Job, { kind: "write" }>>): Promise<void> {
    this.writing = group.map(({ name }) => name);
    let isKept = true;
    try {
      await this.options.folder.write(new Map(group.map(({ name, value }) => [name, value.reveal()])));
      for (const name of this.writing) this.kept?.add(name);
    } catch {
      isKept = false;
      this.log("vault values not kept", { values: group.length });
      // Some may be there.
      void this.lookAgain();
    }
    this.writing = [];
    for (const { done } of group) done(isKept);
  }

  private async tidyGroup(group: ReadonlyArray<Extract<Job, { kind: "tidy" }>>): Promise<void> {
    const names = [...this.allowedNow()];
    try {
      const removed = await this.options.folder.keepOnly(names);
      if (removed > 0) this.log("vault values without an item removed", { values: removed });
    } catch {
      this.log("vault values without an item stay", {});
    }
    try {
      this.kept = await this.options.folder.held(names);
    } catch {
      this.log("vault values not listed", {});
    }
    for (const { done } of group) done();
  }

  private log(event: string, fields: Record<string, LogField>): void {
    this.options.log?.(event, fields);
  }
}

/** Makes the Host the keeper of the Vault's values on a system where no Mac app is. On macOS it does nothing: the app keeps them. */
export function keepVaultValuesInHost(vault: VaultService, options: { supportDir: string; log?: VaultHostValuesOptions["log"]; folder?: SecretFolder }): void {
  const folder = options.folder ?? openSecretFolder(VAULT_SECRET_SERVICE, options.supportDir);
  if (folder) vault.attachHostHolder(new VaultHostValues({ vault, folder, ...(options.log ? { log: options.log } : {}) }));
}
