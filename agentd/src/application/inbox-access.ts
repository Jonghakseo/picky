import { HolderRequestBroker } from "./holder-request-broker.js";
import { MAIN_AGENT_SESSION_ID, type InboxAccess, type InboxAgentOperation, type InboxAgentResult, type InboxItem, type InboxItemState, type InboxItemSummary, type InboxPostInput } from "../domain/inbox.js";

/** The mailbox refused or failed an agent's request. `code` is the mailbox's (`reminderRateLimited`, `reminderNotFound`, ...). */
export class InboxRequestError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export const INBOX_UNAVAILABLE = "The Host that keeps the reminders is not connected";
const INBOX_TIMEOUT = "Reminders did not answer in time";
/** A mailbox post copies attachments; a few seconds is plenty locally, and a tool call should not hang longer. */
const INBOX_REQUEST_TIMEOUT_MS = 15_000;

/**
 * The daemon's side of the `reminderRequests` link: sends an agent's request to the holder (the Host's link) and settles it with the
 * holder's `completeReminderRequest`. Waits for the link while none is connected, at most `timeoutMs` in all. Never sent again when the
 * link drops: a post the Host already applied must not apply twice.
 */
export class InboxRequestHolder<Socket> {
  private readonly broker: HolderRequestBroker<Socket, InboxAgentResult>;

  constructor(
    findHolder: () => Socket | undefined,
    private readonly send: (holder: Socket, event: { type: "reminderRequested"; requestId: string; sessionId: string; operation: InboxAgentOperation }) => void,
  ) {
    this.broker = new HolderRequestBroker({ findHolder, idPrefix: "reminder", label: "reminder", unavailable: INBOX_UNAVAILABLE, timeout: INBOX_TIMEOUT });
  }

  request(sessionId: string, operation: InboxAgentOperation, timeoutMs = INBOX_REQUEST_TIMEOUT_MS): Promise<InboxAgentResult> {
    return this.broker.request(Date.now() + timeoutMs, (holder, requestId) => {
      this.send(holder, { type: "reminderRequested", requestId, sessionId, operation });
    });
  }

  complete(holder: Socket, command: { requestId: string; result?: InboxAgentResult; errorCode?: string; errorMessage?: string }): void {
    if (command.errorMessage || command.errorCode) {
      this.broker.settle(holder, command.requestId, { error: new InboxRequestError(command.errorCode ?? "reminderFailed", command.errorMessage ?? "Reminders refused the request.") });
      return;
    }
    this.broker.settle(holder, command.requestId, { result: command.result ?? {} });
  }

  holderRegistered(holder: Socket): void { this.broker.holderRegistered(holder); }
  holderLeft(holder: Socket): void { this.broker.holderLeft(holder); }
  stop(): void { this.broker.stop(); }
}

export interface DaemonInboxAccessDeps {
  /** Sends the operation to the Host over its link (`AgentdServer.requestInbox`). */
  request(sessionId: string, operation: InboxAgentOperation): Promise<InboxAgentResult>;
  /** The session's name for people: the main agent's display name or the Pickle's title. */
  sessionLabel(sessionId: string): string | undefined;
  /** The title of one of the main agent's Tasks. Throws when there is no such Task. Absent in a daemon without Tasks. */
  taskLabel?(taskId: string): string;
}

/**
 * The daemon's side of agents' mailbox tools (docs/inbox-plan.md 4.5, 4.6). The tool names the session it runs in, so the Host
 * needs no proof of who posts: this object adds the session's name and, for the main agent, checks that a Task it names is its own.
 */
export class DaemonInboxAccess implements InboxAccess {
  constructor(private readonly deps: DaemonInboxAccessDeps) {}

  async post(sessionId: string, input: InboxPostInput): Promise<{ item: InboxItem; replaced: boolean }> {
    let taskLabel: string | undefined;
    if (input.taskId !== undefined) {
      if (sessionId !== MAIN_AGENT_SESSION_ID || !this.deps.taskLabel) {
        throw new InboxRequestError("reminderInvalid", "Only the main agent can name a Task as the source of a reminder.");
      }
      try {
        taskLabel = this.deps.taskLabel(input.taskId);
      } catch {
        throw new InboxRequestError("reminderInvalid", `Unknown Task: ${input.taskId}`);
      }
    }
    const sessionLabel = this.deps.sessionLabel(sessionId);
    const result = await this.deps.request(sessionId, {
      op: "post",
      title: input.title,
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.deliverAt !== undefined ? { deliverAt: input.deliverAt } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
      ...(input.key !== undefined ? { key: input.key } : {}),
      ...(sessionLabel ? { sessionLabel } : {}),
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
      ...(taskLabel ? { taskLabel } : {}),
    });
    return { item: requireItem(result), replaced: result.replaced === true };
  }

  async list(sessionId: string, state?: InboxItemState): Promise<InboxItemSummary[]> {
    const result = await this.deps.request(sessionId, { op: "list", ...(state ? { state } : {}) });
    return result.items ?? [];
  }

  async read(sessionId: string, itemId: string): Promise<InboxItem> {
    return requireItem(await this.deps.request(sessionId, { op: "read", itemId }));
  }

  async markDone(sessionId: string, itemId: string): Promise<InboxItem> {
    return requireItem(await this.deps.request(sessionId, { op: "markDone", itemId }));
  }
}

function requireItem(result: InboxAgentResult): InboxItem {
  if (!result.item) throw new InboxRequestError("reminderFailed", "Reminders answered without the reminder.");
  return result.item;
}
