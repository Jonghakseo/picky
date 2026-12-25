import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../protocol-base.js";
import { VAULT_LIMITS } from "../domain/vault.js";

/**
 * The Vault's commands about values where the Host itself keeps them (`vault-host-values.ts`), for a client without a Mac app. The Mac
 * app does these with its own Keychain and never sends one, and a Host beside it serves none. A client on this computer opts in by naming
 * `vaultHostValues` in `registerAppCapabilities`; a phone is refused.
 *
 * `replaceVaultItemValue` and `registerVaultOtp` bring a value in, and `vaultItemValue` is the one frame that takes one out: to the
 * connection that asked and to nobody else, and only one that registered `vaultReveal` as well. None of the three is ever logged, and a
 * refusal repeats no part of what was sent. There is no way to a one-time code or its key.
 *
 * Fixtures: `contracts/vault/host-values/*.json`.
 */

export const VAULT_HOST_VALUES_CAPABILITY = "vaultHostValues";
/** For the shell alone, which asks the system to verify the user (Windows Hello) before it sends `revealVaultItemValue`. */
export const VAULT_REVEAL_CAPABILITY = "vaultReveal";

const ItemIdSchema = z.string().min(1).max(64);

const HostValuesCommandSchema = z.discriminatedUnion("type", [
  /** Another token or password for an item. Answered with an empty result once it is kept. */
  CommandBaseSchema.extend({ type: z.literal("replaceVaultItemValue"), itemId: ItemIdSchema, value: z.string().min(1).max(VAULT_LIMITS.valueMax) }),
  /** Looks again at which values are there, without reading one. Answered with `withoutValue` and `withoutOtp`, which the snapshots carry too. */
  CommandBaseSchema.extend({ type: z.literal("getVaultValuePresence") }),
  /** Keeps the key of a login's one-time codes: a setup key or an `otpauth://totp/` link as the user gave it. Answered with the item. */
  CommandBaseSchema.extend({ type: z.literal("registerVaultOtp"), itemId: ItemIdSchema, key: z.string().min(1).max(4_000) }),
  /** The text that asks an agent to register a login's one-time code. Answered with `text`. */
  CommandBaseSchema.extend({ type: z.literal("getVaultOtpHandover"), itemId: ItemIdSchema, language: z.enum(["en", "ko"]) }),
]);
export const VaultRevealCommandSchema = CommandBaseSchema.extend({
  type: z.literal("revealVaultItemValue"),
  itemId: ItemIdSchema,
  /** What the user pressed. */
  purpose: z.enum(["show", "copy"]),
  /** Whether the system has just verified the user for this one request. */
  isUserVerified: z.boolean(),
});
export const VaultHostValuesCommandSchema = z.discriminatedUnion("type", [...HostValuesCommandSchema.options, VaultRevealCommandSchema]);
export type VaultHostValuesCommand = z.infer<typeof VaultHostValuesCommandSchema>;

/** Answers `revealVaultItemValue`, before its ack. Never log it. */
export const VaultItemValueEventSchema = EventBaseSchema.extend({
  type: z.literal("vaultItemValue"),
  commandId: z.string(),
  itemId: z.string(),
  /** Absent when none is kept. */
  value: z.string().min(1).optional(),
});

/** Answers the other commands, before their ack. */
export const VaultHostValuesResultEventSchema = EventBaseSchema.extend({
  type: z.literal("vaultHostValuesResult"),
  commandId: z.string(),
  withoutValue: z.array(z.string()).optional(),
  withoutOtp: z.array(z.string()).optional(),
  text: z.string().optional(),
});

/**
 * The `code` of a refusal. `vaultUserCheckRequired`: the user was not verified. The `vaultOtp*` ones say why a key makes no codes: not a
 * key, a counter-based one, an export of several accounts, settings Picky does not make, or a secret that cannot be read.
 */
export type VaultHostValuesErrorCode =
  | "vaultHostValuesNotRegistered" | "vaultRevealNotRegistered" | "vaultUserCheckRequired"
  | "vaultNotFound" | "vaultInvalid" | "vaultWriteFailed" | "vaultAppUnavailable" | "vaultKeychainFailed"
  | "vaultOtpNotAKey" | "vaultOtpNotTimeBased" | "vaultOtpMigrationExport" | "vaultOtpUnsupported" | "vaultOtpInvalidSecret";

export const VAULT_HOST_VALUES_COMMAND_TYPES: ReadonlySet<string> = new Set(HostValuesCommandSchema.options.map((option) => option.shape.type.value as string));
export const VAULT_REVEAL_COMMAND_TYPES: ReadonlySet<string> = new Set([VaultRevealCommandSchema.shape.type.value]);
