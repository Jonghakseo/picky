import { z } from "zod";
import { CommandBaseSchema, EventBaseSchema } from "../protocol-base.js";
import { VaultApprovalSchema, VaultItemDraftSchema, VaultSourceSchema, VaultSubjectSchema } from "../domain/vault.js";

/**
 * Importing the logins of an exported file, for a client that has no Mac app to read it (docs/vault-implementation.md 11). The Host
 * reads the file, holds the plan, and carries it out; the client names the file and shows where the import stands. A client opts in by
 * naming `vaultImport` in `registerAppCapabilities`. Each connection has one import of its own, which ends with the connection.
 *
 * No message here carries a password. New values go to the client that registered `vaultValues` (`vaultValueStoreRequested`), as with
 * `picky vault-add`.
 *
 * Fixtures: `contracts/vault/import/*.json`.
 */

export const VAULT_IMPORT_CAPABILITY = "vaultImport";

const tokenDraft = VaultItemDraftSchema.options[0].shape;

export const VaultImportCommandSchema = z.discriminatedUnion("type", [
  /** Reads the file the user chose or dropped, by its full path. Refused while a read or an import runs. */
  CommandBaseSchema.extend({ type: z.literal("readVaultImportFile"), path: z.string().min(1).max(32_767) }),
  /** Carries out the plan under review. The new logins arrive turned off, with these settings. */
  CommandBaseSchema.extend({
    type: z.literal("startVaultImport"),
    settings: z.object({ subject: VaultSubjectSchema, approval: VaultApprovalSchema, notifySeconds: tokenDraft.notifySeconds, askTimeoutSeconds: tokenDraft.askTimeoutSeconds }).optional(),
    /** Whether the file goes to the trash once every login is in. True when absent: it holds every password as written. */
    trashesFile: z.boolean().optional(),
  }),
  /** Back to choosing a file, keeping nothing that was read. Does nothing while a read or an import runs. */
  CommandBaseSchema.extend({ type: z.literal("resetVaultImport") }),
  /** The dialog closed: what was read is dropped, and an import stops before its next batch. What was made stays. */
  CommandBaseSchema.extend({ type: z.literal("closeVaultImport") }),
]);
export type VaultImportCommand = z.infer<typeof VaultImportCommandSchema>;

const CountSchema = z.number().int().nonnegative();
/** How many names of a kind a review lists; `count` is all of them. */
export const VAULT_IMPORT_REVIEW_NAMES = 200;

export const VaultImportStateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("choose") }),
  z.object({ kind: z.literal("reading") }),
  z.object({ kind: z.literal("unreadable") }),
  z.object({
    kind: z.literal("review"),
    review: z.object({
      fileName: z.string(),
      read: CountSchema,
      added: CountSchema,
      unchanged: CountSchema,
      updates: z.object({ count: CountSchema, logins: z.array(z.object({ name: z.string(), host: z.string(), username: z.string() })) }),
      skipped: z.object({
        count: CountSchema,
        logins: z.array(z.object({ site: z.string(), username: z.string(), reason: z.enum(["emptyPassword", "passwordTooLong", "notHTTPS", "invalidHost", "usernameTooLong", "usernameInvalid"]) })),
      }),
    }),
  }),
  z.object({ kind: z.literal("writing"), done: CountSchema, total: CountSchema }),
  z.object({
    kind: z.literal("done"),
    outcome: z.object({ created: CountSchema, updated: CountSchema, failed: CountSchema }),
    source: VaultSourceSchema,
    /** Whether the file went to the trash. Absent when it was not asked to, or something failed. */
    isFileTrashed: z.boolean().optional(),
  }),
]);
export type VaultImportState = z.infer<typeof VaultImportStateSchema>;

/** Where this connection's import stands: to the client that runs it, after each change. */
export const VaultImportUpdatedEventSchema = EventBaseSchema.extend({
  type: z.literal("vaultImportUpdated"),
  state: VaultImportStateSchema,
});

/** `vaultImportNotReady`: there is no plan with something to import. */
export type VaultImportErrorCode = "vaultImportNotRegistered" | "vaultImportBusy" | "vaultImportNotReady" | "vaultInvalid";

export const VAULT_IMPORT_COMMAND_TYPES: ReadonlySet<string> = new Set(
  VaultImportCommandSchema.options.map((option) => option.shape.type.value as string),
);
