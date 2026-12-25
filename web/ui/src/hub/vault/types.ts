/**
 * What the Vault page is given and asks for. The page knows that a value is set, not what it is: one comes in only when the user asks to
 * see it, and goes when the dialog closes. What the user types goes out once, with the action that saves it. No one-time code comes in.
 */
import type { VaultGrant, VaultItem, VaultItemDraft, VaultItemPatch, VaultItemsPatch, VaultUse } from "@src/domain/vault";
import type { VaultImportCommand, VaultImportState } from "@src/host/vault-import-protocol";

export type { VaultGrant, VaultItem, VaultItemPatch, VaultItemsPatch, VaultUse };
export type VaultSource = NonNullable<VaultItem["source"]>;
/** The caller makes the id. */
export type NewItem = VaultItemDraft extends infer Draft ? (Draft extends VaultItemDraft ? Omit<Draft, "id"> : never) : never;

/** The Host's refusals, and what can go wrong before it. */
export type FailureCode = "vaultNameTaken" | "vaultNotFound" | "vaultInvalid" | "vaultWriteFailed" | "disconnected" | "timedOut" | "emptyValue" | "keyStore" | "noValue" | "other";
/** A stored value the user asked to see. None: this computer has none for the item. */
export type Shown = { value: string | undefined } | { failure: FailureCode };
/** Undefined when it was done. */
export type Outcome = Promise<FailureCode | undefined>;
export interface BatchOutcome {
  done: number;
  failed: number;
}

/** What a setup key says about itself. The key stays with whoever read it. */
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
    show(id: string): Promise<Shown>;
    /** Straight to the clipboard, past the page. */
    copy(id: string): Outcome;
    replace(id: string, value: string): Outcome;
  };
  otp: {
    /** How the item's codes are made; undefined when its key cannot be read. */
    describe(id: string): Promise<OtpKey | undefined>;
    /** The code of the moment of the press. Without an id: of the key read last. Absent where nobody gives codes out: then there is no code to stand for either. */
    copyCode?(id?: string): Outcome;
    /** Each reads a key and keeps it until `add` or `discard`. Undefined when nothing was read and there is nothing to say about it. */
    chooseImage(): Promise<OtpRead | undefined>;
    dropped(file: File | undefined): Promise<OtpRead | undefined>;
    /** `data`: what a paste event brought. Without it, by the button, whoever may reads the clipboard. */
    paste(data?: DataTransfer): Promise<OtpRead | undefined>;
    typed(text: string): Promise<OtpRead | undefined>;
    /** Absent where the screen cannot be read. */
    findOnScreen?(): Promise<OtpRead>;
    /** Keeps the key read last. */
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
