import { MAIN_AGENT_SESSION_ID, type InboxAgentOperation, type InboxAgentResult, type InboxSource } from "../domain/inbox.js";
import type { InboxService } from "./inbox-service.js";

/**
 * Applies an agent's mailbox request that arrived on the Host's link to the daemon hosting the agent's session (`reminderRequested`).
 * The daemon names the session; the link already checked that a child only speaks for its own Pickle. The main agent's post may
 * name one of its Tasks, which the primary checked before sending.
 */
export async function answerAgentInboxRequest(inbox: InboxService, sessionId: string, operation: InboxAgentOperation): Promise<InboxAgentResult> {
  switch (operation.op) {
    case "post": {
      const { item, replaced } = await inbox.post({
        title: operation.title,
        ...(operation.body !== undefined ? { body: operation.body } : {}),
        ...(operation.deliverAt !== undefined ? { deliverAt: Date.parse(operation.deliverAt) } : {}),
        ...(operation.attachments ? { attachments: operation.attachments } : {}),
        ...(operation.key !== undefined ? { key: operation.key } : {}),
        source: agentSource(sessionId, operation),
      });
      return { item, replaced };
    }
    case "list": return { items: await inbox.list(operation.state) };
    case "read": return { item: await inbox.get(operation.itemId) };
    case "markDone": return { item: await inbox.setDone(operation.itemId, true) };
  }
}

function agentSource(sessionId: string, operation: Extract<InboxAgentOperation, { op: "post" }>): InboxSource {
  if (sessionId !== MAIN_AGENT_SESSION_ID) return { kind: "pickle", sessionId, ...(operation.sessionLabel ? { label: operation.sessionLabel } : {}) };
  if (operation.taskId !== undefined) return { kind: "task", sessionId, taskId: operation.taskId, ...(operation.taskLabel ? { label: operation.taskLabel } : {}) };
  return { kind: "main", sessionId, ...(operation.sessionLabel ? { label: operation.sessionLabel } : {}) };
}
