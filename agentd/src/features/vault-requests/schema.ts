import { z } from "zod";
import { VaultAgentOperationSchema, VaultAgentResultSchema } from "../../domain/vault.js";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

/**
 * What an agent's Vault tools ask of the Host on the daemon's link to it, and what the Host asks back (docs/vault-implementation.md
 * 7.2). The daemon asks the holder of `vaultRequests` (the Host's link) and the Host, which keeps the items, rules, and approvals,
 * answers. No app takes part. One answer carries a credential: the done outcome of a command (14), whose token the daemon puts in the
 * command's environment. The daemon's log keeps no result of this link (`server-log-fields.ts`).
 */
export const vaultRequestsCommandSchemas = [
  // The holder of `vaultRequests` answers `vaultRequested`: the result of the operation, or why it was refused (`errorCode` is the Vault's code).
  CommandBaseSchema.extend({
    type: z.literal("completeVaultRequest"),
    requestId: z.string().min(1),
    result: VaultAgentResultSchema.optional(),
    errorCode: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
  }),
] as const;

export const vaultRequestsEventSchemas = [
  // To the holder of `vaultRequests` (the Host): an agent of `sessionId` uses its Vault tool. The daemon names the session it hosts.
  EventBaseSchema.extend({
    type: z.literal("vaultRequested"),
    requestId: z.string().min(1),
    sessionId: z.string().min(1),
    operation: VaultAgentOperationSchema,
  }),
] as const;

/**
 * The confirmation Picky's own Vault tools ask for (docs/vault-implementation.md 7.3, 10.6), as a member of the extension UI
 * presentation union (`PickyExtensionUiPresentationSchema` in protocol.ts). The question has one radio, `scope`, whose option values are
 * `scopes`; the app shows Allow / Don't allow buttons and, when `timeoutSeconds` is set, "no answer in N seconds denies it".
 */
export const VaultUseApprovalPresentationSchema = z.object({
  code: z.literal("vaultUseApproval"),
  params: z.object({
    item: z.string(),
    requesterKind: z.enum(["main", "pickle"]),
    /** The title of the main agent's Task that asks (docs/vault-implementation.md 15); absent when the agent itself asks. */
    requesterTask: z.string().optional(),
    requesterLabel: z.string().optional(),
    target: z.string(),
    scopes: z.array(z.enum(["once", "session", "always"])),
    // Absent: a request with a token. `browser`: the login is filled into a page, and `secrets` says which of its password and one-time
    // code go in; `otpEnroll`: Picky reads a QR code and keeps its key. `target` is then the tab's host and path. `command`: the
    // token goes into a command's environment, and `target` is `NAME=… command`.
    route: z.enum(["browser", "otpEnroll", "command"]).optional(),
    secrets: z.array(z.enum(["password", "otp"])).optional(),
    timeoutSeconds: z.number().int().positive().optional(),
  }),
});
