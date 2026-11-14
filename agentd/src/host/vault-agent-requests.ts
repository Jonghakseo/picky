import type { VaultAgentOperation, VaultAgentResult } from "../domain/vault.js";
import type { VaultService } from "./vault-service.js";

/**
 * Applies an agent's Vault request that arrived on the Host's link to the daemon hosting the agent's session (`vaultRequested`).
 * The daemon names the session; the link already checked that a child only speaks for its own Pickle. The answer holds a
 * response with the value taken out of it, or a ticket for the user's approval. One answer carries a credential: a command's token
 * (docs/vault-implementation.md 14), for the daemon to put in that command's environment. `linkId` names the
 * link the request came in on, so what the request waits for ends when that link closes (`VaultService.linkClosed`).
 */
export async function answerAgentVaultRequest(vault: VaultService, sessionId: string, operation: VaultAgentOperation, linkId?: string): Promise<VaultAgentResult> {
  switch (operation.op) {
    case "list": return { items: vault.list(sessionId) };
    case "begin": return { outcome: await vault.begin(sessionId, operation.requester, operation.action, linkId) };
    case "resolve": return { outcome: await vault.resolve(sessionId, operation.ticketId, operation.decision, linkId) };
    case "cancel": vault.cancel(sessionId, operation.callId); return {};
  }
}
