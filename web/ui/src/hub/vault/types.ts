/**
 * What the Vault page is given and asks for. No secret comes in: the page knows that a value is set, not what it is. What the user
 * types goes out once, with the action that saves it; showing and copying a stored value, and one-time codes, are the shell's.
 */
import type { VaultGrant, VaultItem, VaultItemDraft, VaultItemPatch, VaultItemsPatch, VaultUse } from "@src/domain/vault";
import type { VaultImportCommand, VaultImportState } from "@src/host/vault-import-protocol";

export type { VaultGrant, VaultItem, VaultItemPatch, VaultItemsPatch, VaultUse };
export type VaultSource = NonNullable<VaultItem["source"]>;
/** The caller makes the id. */
export type NewItem = VaultItemDraft extends infer Draft ? (Draft extends VaultItemDraft ? Omit<Draft, "id"> : never) : never;

/** The Host's refusals, and what can go wrong before it. */
export type FailureCode = "vaultNameTaken" | "vaultNotFound" | "vaultInvalid" | "vaultWriteFailed" | "disconnected" | "timedOut" | "emptyValue" | "keyStore" | "other";
/** Undefined when it was done. */
export type Outcome = Promise<FailureCode | undefined>;
export interface BatchOutcome {
  done: number;
  failed: number;
}

/** What a setup key says about itself. The key stays with the shell. */
export interface OtpKey {
  issuer?: string;
  account?: string;
  digits: number;
  /** Seconds a code holds. */
  period: number;
}
export type OtpIssue = "noQR" | "imageUnreadable" | "dropUnreadable" | "clipboardEmpty" | "screen" | "notAKey" | "notTimeBased" | "migrationExport" | "unsupported" | "invalidSecret";
export type OtpRead = { from: "image" | "key" } & ({ key: OtpKey } | { issue: OtpIssue });
export type OtpHelper = { kind: "main" } | { kind: "pickle"; id: string };

/**
 * Where an import stands, as the Host tells it: counts and names. The plan itself holds passwords and stays there. A review names at
 * most 200 logins of a kind; `count` is all of them.
 */
export type ImportState = VaultImportState;
export type ImportReview = Extract<ImportState, { kind: "review" }>["review"];
export type ImportOutcome = Extract<ImportState, { kind: "done" }>["outcome"];
export type SkipReason = ImportReview["skipped"]["logins"][number]["reason"];

export interface VaultData {
  isConnected: boolean;
  /** Absent until the Host's list has come on this connection. */
  items?: readonly VaultItem[];
  grants: readonly VaultGrant[];
  /** Ids of items whose value, or whose OTP key, this computer does not hold. */
  withoutValue: readonly string[];
  withoutOtp: readonly string[];
  importing: ImportState;
}

export interface VaultActions {
  /** Each resolves after the snapshot that carries the change. */
  update(id: string, patch: VaultItemPatch): Outcome;
  updateMany(ids: readonly string[], patch: VaultItemsPatch): Promise<BatchOutcome>;
  create(item: NewItem, value: string): Outcome;
  remove(id: string): Outcome;
  /** Those of the source that are off when it runs. */
  removeDisabled(source: VaultSource): Promise<BatchOutcome>;
  /** Newest first; undefined when they could not be read. */
  listUses(id: string, limit: number): Promise<readonly VaultUse[] | undefined>;
  revokeGrant(grant: VaultGrant): Outcome;
  /** Looks again which values are here. */
  checkValues(): void;
  value: {
    /** In a window of the shell. */
    show(id: string): Outcome;
    copy(id: string): Outcome;
    replace(id: string, value: string): Outcome;
  };
  otp: {
    /** How the item's codes are made; undefined when its key cannot be read. */
    describe(id: string): Promise<OtpKey | undefined>;
    /** The code of the moment of the press. Without an id: of the key read last. */
    copyCode(id?: string): Outcome;
    /** Each reads a key and keeps it until `add` or `discard`. Undefined when nothing was read and there is nothing to say about it. */
    chooseImage(): Promise<OtpRead | undefined>;
    dropped(file: File | undefined): Promise<OtpRead | undefined>;
    paste(): Promise<OtpRead | undefined>;
    typed(text: string): Promise<OtpRead | undefined>;
    /** Absent where the screen cannot be read. */
    findOnScreen?(): Promise<OtpRead>;
    add(id: string): Outcome;
    discard(): void;
    remove(id: string): Outcome;
    /** Hands the setup to an agent; undefined when it did not go through. Absent where there is no agent to ask. */
    handOver?(id: string): Promise<OtpHelper | undefined>;
    openHelper(helper: OtpHelper): void;
  };
  imports: {
    chooseFile(): void;
    dropped(file: File): void;
    start(options: Pick<Extract<VaultImportCommand, { type: "startVaultImport" }>, "settings" | "trashesFile">): void;
    /** Back to choosing a file. */
    reset(): void;
    /** The dialog has closed: what was read is dropped, and writing stops before its next batch. */
    close(): void;
  };
}
