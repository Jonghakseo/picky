import { z } from "zod";
import { VaultAgentOperationSchema, VaultAgentResultSchema } from "../../domain/vault.js";
import { CommandBaseSchema, EventBaseSchema } from "../../protocol-base.js";

/**
 * What an agent's Vault tools ask of the Host on the daemon's link to it, and what the Host asks back (docs/vault-implementation.md
 * 7.2). The daemon asks the holder of `vaultRequests` (the Host's link) and the Host, which keeps the items, rules, and approvals,
 * answers. No app takes part, and nothing on this link carries a credential.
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
