/**
 * What the Vault page reads and asks. A value goes out once, with the command that keeps it. One comes back in the answer to
 * `vaultItems.showValue` alone, after the system verified the user; never in a topic. No one-time code and no key ever does.
 */
import type { VaultGrant, VaultItem, VaultItemDraft, VaultItemPatch, VaultItemsPatch, VaultUse } from "@src/domain/vault";
import type { VaultImportCommand, VaultImportState } from "@src/host/vault-import-protocol";

export interface VaultPageTopicStates {
  /** Only with a presenter, as `vault`. */
  vaultItems: VaultItemsState;
  /**
   * Where the import of an exported file stands. There is one for all pages; when the last page stops looking at it, what was read is
   * dropped and writing stops before its next batch.
   */
  vaultImport: VaultImportState;
}

export interface VaultItemsState {
  /** False until the Host's list came on this connection: an empty one means nothing before that. */
  loaded: boolean;
  /** In the Host's order. All of them, since the page searches, counts and groups them: about 400 bytes each. */
  items: VaultItem[];
  grants: VaultGrant[];
  /** Ids of items this computer has no value for, and of logins whose one-time code has no key. Absent while nobody looked: draw no warning. */
  withoutValue?: string[];
  withoutOtp?: string[];
}

/** What a setup key says about the codes it makes. */
export interface VaultOtpKey {
  issuer?: string;
  account?: string;
  digits: number;
  /** Seconds a code holds. */
  period: number;
}

/** client-core makes the id. */
export type NewVaultItem = VaultItemDraft extends infer Draft ? (Draft extends VaultItemDraft ? Omit<Draft, "id"> : never) : never;
type ImportStart = Extract<VaultImportCommand, { type: "startVaultImport" }>;
interface Batch {
  done: number;
  failed: number;
}

/** Refused with the Host's codes: `vaultNameTaken`, `vaultNotFound`, `vaultInvalid`, `vaultWriteFailed`, `vaultNotRegistered`, .... */
export interface VaultPageCommands {
  /** Refused with `emptyValue`, and with `vaultAppUnavailable` or `vaultKeychainFailed` when nobody kept the value: then there is no item either. */
  "vaultItems.create": { args: { item: NewVaultItem; value: string }; result: { id: string } };
  "vaultItems.update": { args: { itemId: string; patch: VaultItemPatch }; result: null };
  /** 500 at a time; the first refused batch ends it. An item that is gone counts as neither. */
  "vaultItems.updateMany": { args: { itemIds: string[]; patch: VaultItemsPatch }; result: Batch };
  "vaultItems.remove": { args: { itemId: string }; result: null };
  /** Those of the source that are off when their batch leaves. */
  "vaultItems.removeDisabled": { args: { source: NonNullable<VaultItem["source"]> }; result: Batch };
  /** Newest first; 50 without a limit, at most 200. */
  "vaultItems.uses": { args: { itemId?: string; limit?: number }; result: { uses: VaultUse[] } };
  /** For one secret, or both without `secret`. */
  "vaultItems.revokeGrant": { args: { itemId: string; sessionId: string; secret?: VaultGrant["secret"] }; result: null };
  /** The next use reads the new one. Refused with `emptyValue`, `vaultNotFound`, `vaultKeychainFailed`, or `vaultHostValuesNotRegistered` beside a Mac app, which keeps the values itself. */
  "vaultItems.replaceValue": { args: { itemId: string; value: string }; result: null };
  /** Has the Host look which values are there. What it found is in the topic. */
  "vaultItems.checkValues": { args: Record<string, never>; result: null };
  /**
   * The stored value, after the shell had the system verify the user for this one request. Undefined when none is kept. Refused with
   * `userNotVerified` when the user declined, or when this shell or this computer cannot ask.
   */
  "vaultItems.showValue": { args: { itemId: string }; result: { value?: string } };
  /** The same, straight to the clipboard and out of its history. `isCopied: false` when none is kept. */
  "vaultItems.copyValue": { args: { itemId: string }; result: { isCopied: boolean } };
  /**
   * What a setup key or an `otpauth` link would make, without keeping it. Refused with `vaultOtpNotAKey`, `vaultOtpNotTimeBased`,
   * `vaultOtpMigrationExport`, `vaultOtpUnsupported`, or `vaultOtpInvalidSecret`. The next one refuses the same.
   */
  "vaultItems.readOtpKey": { args: { key: string }; result: VaultOtpKey };
  /** Keeps the key and gives the login a one-time code; one that had lost its key keeps its settings. */
  "vaultItems.registerOtp": { args: { itemId: string; key: string }; result: null };
  /** Asks the main agent to register the login's one-time code, or a new Pickle where only Pickles may use the item. */
  "vaultItems.handOverOtp": { args: { itemId: string }; result: { kind: "main" } | { kind: "pickle"; sessionId: string } };
  /** Asks the shell for the file and has it read. `chosen: false` when the user closed the dialog. */
  "vaultImport.chooseFile": { args: Record<string, never>; result: { chosen: boolean } };
  /** A dropped file by its full path, which only the shell knows. The Host reads it; what it found comes in the topic. */
  "vaultImport.read": { args: { path: string }; result: null };
  /** Refused with `vaultImportNotReady` when there is nothing to import, or nobody to keep the passwords. */
  "vaultImport.start": { args: Pick<ImportStart, "settings" | "trashesFile">; result: null };
  /** Back to choosing a file. */
  "vaultImport.reset": { args: Record<string, never>; result: null };
  "vaultImport.close": { args: Record<string, never>; result: null };
}
