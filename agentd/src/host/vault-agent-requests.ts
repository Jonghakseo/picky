import type { VaultAgentOperation, VaultAgentResult } from "../domain/vault.js";
import type { VaultService } from "./vault-service.js";

/**
 * Applies an agent's Vault request that arrived on the Host's link to the daemon hosting the agent's session (`vaultRequested`).
 * The daemon names the session; the link already checked that a child only speaks for its own Pickle. Nothing on this link carries a
 * credential: the answer holds the response with the value taken out of it, or a ticket for the user's approval.
 */
export async function answerAgentVaultRequest(vault: VaultService, sessionId: string, operation: VaultAgentOperation): Promise<VaultAgentResult> {
  switch (operation.op) {
    case "list": return { items: vault.list(sessionId) };
    case "begin": return { outcome: await vault.begin(sessionId, operation.requester, operation.action) };
    case "resolve": return { outcome: await vault.resolve(sessionId, operation.ticketId, operation.decision) };
  }
}
