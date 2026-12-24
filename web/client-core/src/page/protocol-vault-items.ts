/**
 * What the Vault page reads and asks. No value of a credential ever comes to a page. One goes out once, with `vaultItems.create`; the
 * Host hands it to the client that keeps values (`vaultValues`).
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
