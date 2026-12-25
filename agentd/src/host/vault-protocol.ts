import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../protocol-base.js";
import {
  VaultGrantSchema,
  VaultItemDraftSchema,
  VaultItemPatchSchema,
  VaultItemSchema,
  VaultItemsPatchSchema,
  VaultNoticeSchema,
  VaultSecretSchema,
  VaultUseSchema,
  VAULT_LIMITS,
} from "../domain/vault.js";

/**
 * The Vault's messages on the Host's session endpoint (docs/vault-implementation.md 7.1). The Host answers them itself and never
 * forwards them to a daemon. The Mac app's Hub page sends the commands and registers `vault` to be sent the snapshot; the same app
 * registers `vaultValues` to be asked for a credential's value, which it reads from the Keychain and answers with
 * `completeVaultValueRequest`. The Host removes both capability names before it passes a registration on.
 *
 * `picky vault-*` (the CLI) connects once without registering, like `picky inbox-*`, and may send only the commands in
 * `VAULT_OPEN_COMMAND_TYPES`: reading the list, changing the shared settings, removing items, and adding one with its value (13). It is never attached as a client, so it gets
 * no snapshot and does not count as a screen that can show a notice.
 *
 * Three frames carry a value: `completeVaultValueRequest` (the app's answer to a use), `createVaultItemWithValue` (the CLI adds an
 * item), and `vaultValueStoreRequested` (the Host hands that new value to the app, which keeps it in the Keychain). None is logged
 * anywhere: the relay parses them without echoing any part of them (`session-relay-vault.ts`). Agents do not use these messages: their tools reach the Host on the daemon's own link
 * (`vaultRequested`, see `completion-links.ts`).
 */

export const VAULT_CAPABILITY = "vault";
export const VAULT_VALUES_CAPABILITY = "vaultValues";
/**
 * The list and its management without the promise `vault` makes, to show the uses that wait: such a client does not count as a screen for
 * "notify, then use". For a page that draws the list and no notices. With `vault` as well it adds nothing.
 */
export const VAULT_LIST_CAPABILITY = "vaultList";

const ItemIdSchema = z.string().min(1).max(64);

export const VaultCommandSchema = z.discriminatedUnion("type", [
  /** The app wrote the value into the Keychain under this id first, and removes it again when this fails. */
  CommandBaseSchema.extend({ type: z.literal("createVaultItem"), item: VaultItemDraftSchema }),
  /**
   * An import (docs/vault-implementation.md 11.4). The elements are checked one by one against `VaultItemDraftSchema` by the service, so a
   * wrong one is rejected alone instead of taking the whole command down; only the count is checked here. The app wrote each value into
   * the Keychain first and removes those of the rejected ones.
   */
  CommandBaseSchema.extend({ type: z.literal("createVaultItems"), items: z.array(z.unknown()).min(1).max(VAULT_LIMITS.itemsBatchMax) }),
  /**
   * The app removes the Keychain value of each id in the answer's `removed` after this succeeds. An id that is not an item is skipped
   * (11.7). When the CLI sent it (`picky vault-remove`), the app removes the values of the items that left its list (13).
   */
  CommandBaseSchema.extend({ type: z.literal("removeVaultItems"), itemIds: z.array(ItemIdSchema).min(1).max(VAULT_LIMITS.itemsBatchMax) }),
  /**
   * `picky vault-add` (13.3): a new item and its value in one command, because the CLI cannot write the app's Keychain. The Host
   * creates the item turned off, hands the value to the value holder (`vaultValueStoreRequested`), and turns the item on once the
   * app has kept it; when the app cannot, the item is removed again. Answered with the item, or `vaultAppUnavailable` when no app
   * is there to keep the value.
   */
  CommandBaseSchema.extend({ type: z.literal("createVaultItemWithValue"), item: VaultItemDraftSchema, value: z.string().min(1).max(VAULT_LIMITS.valueMax) }),
  /** `picky vault-list` (13): every item with its settings, as the snapshot lists them. No value is in an item. */
  CommandBaseSchema.extend({ type: z.literal("listVaultItems") }),
  CommandBaseSchema.extend({ type: z.literal("updateVaultItem"), itemId: ItemIdSchema, patch: VaultItemPatchSchema }),
  /** One change of the shared settings for many items (12). An id that is not an item is skipped; the answer's `updated` names the rest. */
  CommandBaseSchema.extend({ type: z.literal("updateVaultItems"), itemIds: z.array(ItemIdSchema).min(1).max(VAULT_LIMITS.itemsBatchMax), patch: VaultItemsPatchSchema }),
  /** The app removes the Keychain value after this succeeds. */
  CommandBaseSchema.extend({ type: z.literal("removeVaultItem"), itemId: ItemIdSchema }),
  CommandBaseSchema.extend({ type: z.literal("listVaultUses"), itemId: ItemIdSchema.optional(), limit: z.number().int().min(1).max(200).optional() }),
  /** The user takes back "until this Pickle ends" for one Pickle: for one `secret`, or (absent) for both the password and the code. */
  CommandBaseSchema.extend({ type: z.literal("revokeVaultGrant"), itemId: ItemIdSchema, sessionId: z.string().min(1).max(256), secret: VaultSecretSchema.optional() }),
  CommandBaseSchema.extend({ type: z.literal("resolveVaultNotice"), noticeId: z.string().min(1).max(128), action: z.enum(["cancel", "useNow"]) }),
  /** The answer to `vaultValueRequested`: the value, or why there is none. Only the client that was asked can answer. */
  CommandBaseSchema.extend({
    type: z.literal("completeVaultValueRequest"),
    requestId: z.string().min(1).max(128),
    value: z.string().max(VAULT_LIMITS.valueMax).optional(),
    /** For the answer to `field: "otpCode"`: how long the code is still good for. */
    expiresInSeconds: z.number().int().min(0).max(300).optional(),
    errorCode: z.enum(["vaultValueMissing", "vaultKeychainFailed"]).optional(),
  }).refine((command) => (command.value !== undefined) !== (command.errorCode !== undefined), "Give a value or an error code."),
  /** The answer to `vaultValueStoreRequested` (13.3): the app kept the value, or why it could not. Only the client that was asked can answer. */
  CommandBaseSchema.extend({
    type: z.literal("completeVaultValueStore"),
    requestId: z.string().min(1).max(128),
    errorCode: z.enum(["vaultKeychainFailed"]).optional(),
  }),
  /**
   * The answer to `vaultOtpEnrollRequested` (10.5): the app read the QR code in the picture and kept its seed in the Keychain, and says
   * only what the code is for; or why it could not. Only the client that was asked can answer, and nothing of the picture is in it.
   */
  CommandBaseSchema.extend({
    type: z.literal("completeVaultOtpEnroll"),
    requestId: z.string().min(1).max(128),
    issuer: z.string().max(200).optional(),
    account: z.string().max(200).optional(),
    errorCode: z.enum(["vaultOtpNoQr", "vaultOtpUnsupported", "vaultKeychainFailed"]).optional(),
  }).refine((command) => command.errorCode === undefined || (command.issuer === undefined && command.account === undefined), "An error carries no issuer or account."),
]);
export type VaultCommand = z.infer<typeof VaultCommandSchema>;

export const VAULT_COMMAND_TYPES: ReadonlySet<string> = new Set(
  VaultCommandSchema.options.map((option) => option.shape.type.value as string),
);

/** The commands a client may send without registering `vault` (the CLI). Every other management command needs the registration. */
export const VAULT_OPEN_COMMAND_TYPES: ReadonlySet<string> = new Set(["listVaultItems", "updateVaultItems", "removeVaultItems", "createVaultItemWithValue"] satisfies Array<VaultCommand["type"]>);

/** The answers of the value holder. They need no `vault` registration: the service takes one only from the connection it asked. */
export const VAULT_PROVIDER_ANSWER_TYPES: ReadonlySet<string> = new Set(["completeVaultValueRequest", "completeVaultOtpEnroll", "completeVaultValueStore"] satisfies Array<VaultCommand["type"]>);

/** The answer to one command, sent to the client that asked and followed by its `ack`. */
export const VaultCommandResultEventSchema = EventBaseSchema.extend({
  type: z.literal("vaultCommandResult"),
  commandId: z.string(),
  /** `createVaultItem`, `updateVaultItem`, `createVaultItemWithValue`: the item as stored. */
  item: VaultItemSchema.optional(),
  /** `listVaultItems`: every item, in the snapshot's order. */
  items: z.array(VaultItemSchema).optional(),
  /** `listVaultUses`: newest first. */
  uses: z.array(VaultUseSchema).optional(),
  /** `createVaultItems`: the ids that were created, in the order sent. */
  created: z.array(z.string()).optional(),
  /** `removeVaultItems`: the ids actually removed, in the order sent. */
  removed: z.array(z.string()).optional(),
  /** `updateVaultItems`: the ids that are items and now read as the patch says, in the order sent. */
  updated: z.array(z.string()).optional(),
  /** `createVaultItems`: the elements that were not created, by their place in `items`. */
  rejected: z.array(z.object({ index: z.number().int().nonnegative(), code: z.enum(["vaultInvalid", "vaultNameTaken"]) })).optional(),
});

/** Every item, grant, and waiting notice, to every client that registered `vault`, when it registers and after each change. */
export const VaultSnapshotEventSchema = EventBaseSchema.extend({
  type: z.literal("vaultSnapshot"),
  revision: z.number().int().nonnegative(),
  items: z.array(VaultItemSchema),
  grants: z.array(VaultGrantSchema),
  notices: z.array(VaultNoticeSchema),
  /** Only from a Host that keeps the values itself (`vault-host-values-protocol.ts`), once it knows: the items it holds no value for, and the logins whose one-time code has no key. */
  withoutValue: z.array(z.string()).optional(),
  withoutOtp: z.array(z.string()).optional(),
});

/** To the one client that holds `vaultValues` (the most recent desktop): read this item's value from the Keychain and answer. */
export const VaultValueRequestedEventSchema = EventBaseSchema.extend({
  type: z.literal("vaultValueRequested"),
  requestId: z.string(),
  itemId: z.string(),
  /** A token (an API token item), a login's password, or the current one-time code of its seed. */
  field: z.enum(["token", "password", "otpCode"]),
});

/**
 * To the one client that holds `vaultValues`: keep `value` in the Keychain as this item's token or password and answer with
 * `completeVaultValueStore` (13.3). The only event that carries a value; it goes to that one client and is never logged.
 */
export const VaultValueStoreRequestedEventSchema = EventBaseSchema.extend({
  type: z.literal("vaultValueStoreRequested"),
  requestId: z.string(),
  itemId: z.string(),
  field: z.enum(["token", "password"]),
  value: z.string(),
});

/**
 * To the one client that holds `vaultValues`: the picture of a tab at `imagePath` (a file the Host wrote, 0600, removed when the use
 * ends) shows a QR code for a one-time code; read it, keep its seed in the Keychain for `itemId`, and answer with `completeVaultOtpEnroll`.
 */
export const VaultOtpEnrollRequestedEventSchema = EventBaseSchema.extend({
  type: z.literal("vaultOtpEnrollRequested"),
  requestId: z.string(),
  itemId: z.string(),
  imagePath: z.string(),
});

/** `vaultAppUnavailable` and `vaultKeychainFailed` answer only `createVaultItemWithValue`: no app took the value, or its Keychain did not. */
export const VaultErrorCodeSchema = z.enum(["vaultNotFound", "vaultInvalid", "vaultNameTaken", "vaultWriteFailed", "vaultAppUnavailable", "vaultKeychainFailed"]);
export type VaultErrorCode = z.infer<typeof VaultErrorCodeSchema>;
