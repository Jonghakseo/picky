import { HolderRequestBroker } from "./holder-request-broker.js";
import { MAIN_AGENT_SESSION_ID, type InboxAccess, type InboxAgentOperation, type InboxAgentResult, type InboxItem, type InboxItemState, type InboxItemSummary, type InboxPostInput } from "../domain/inbox.js";

/** The mailbox refused or failed an agent's request. `code` is the mailbox's (`inboxRateLimited`, `inboxNotFound`, ...). */
export class InboxRequestError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export const INBOX_UNAVAILABLE = "The Host that keeps the inbox is not connected";
const INBOX_TIMEOUT = "The inbox did not answer in time";
/** A mailbox post copies attachments; a few seconds is plenty locally, and a tool call should not hang longer. */
const INBOX_REQUEST_TIMEOUT_MS = 15_000;

/**
 * The daemon's side of the `inboxRequests` link: sends an agent's request to the holder (the Host's link) and settles it with the
 * holder's `completeInboxRequest`. Waits for the link while none is connected, at most `timeoutMs` in all. Never sent again when the
 * link drops: a post the Host already applied must not apply twice.
 */
export class InboxRequestHolder<Socket> {
  private readonly broker: HolderRequestBroker<Socket, InboxAgentResult>;

  constructor(
    findHolder: () => Socket | undefined,
    private readonly send: (holder: Socket, event: { type: "inboxRequested"; requestId: string; sessionId: string; operation: InboxAgentOperation }) => void,
  ) {
    this.broker = new HolderRequestBroker({ findHolder, idPrefix: "inbox", label: "inbox", unavailable: INBOX_UNAVAILABLE, timeout: INBOX_TIMEOUT });
  }

  request(sessionId: string, operation: InboxAgentOperation, timeoutMs = INBOX_REQUEST_TIMEOUT_MS): Promise<InboxAgentResult> {
    return this.broker.request(Date.now() + timeoutMs, (holder, requestId) => {
      this.send(holder, { type: "inboxRequested", requestId, sessionId, operation });
    });
  }

  complete(holder: Socket, command: { requestId: string; result?: InboxAgentResult; errorCode?: string; errorMessage?: string }): void {
    if (command.errorMessage || command.errorCode) {
      this.broker.settle(holder, command.requestId, { error: new InboxRequestError(command.errorCode ?? "inboxFailed", command.errorMessage ?? "The inbox refused the request.") });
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
        throw new InboxRequestError("inboxInvalid", "Only the main agent can name a Task as the source of an inbox item.");
      }
      try {
        taskLabel = this.deps.taskLabel(input.taskId);
      } catch {
        throw new InboxRequestError("inboxInvalid", `Unknown Task: ${input.taskId}`);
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

/**
 * The mailbox as one scheduled job's run sees it (docs/inbox-plan.md 4.5). The primary runs the tools of the job's Task worker over
 * it (`runtime/task/inbox-calls.ts`), after checking that the worker is that job's run in flight. A post is the job's (`cron` source,
 * so the Hub opens the job and the limits count per job); the list and reads are the job's own earlier items, so a run can tell what
 * an earlier run already delivered without reading the rest of the user's inbox. Nothing is marked handled: only the user says that.
 * The session ids the tools pass are ignored: the job is fixed when this object is made.
 */
export class ScheduledJobInboxAccess implements InboxAccess {
  constructor(
    private readonly jobId: string,
    private readonly request: (sessionId: string, operation: InboxAgentOperation) => Promise<InboxAgentResult>,
  ) {}

  async post(_sessionId: string, input: InboxPostInput): Promise<{ item: InboxItem; replaced: boolean }> {
    const result = await this.request(MAIN_AGENT_SESSION_ID, {
      op: "post",
      title: input.title,
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.deliverAt !== undefined ? { deliverAt: input.deliverAt } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
      ...(input.key !== undefined ? { key: input.key } : {}),
      cronJobId: this.jobId,
    });
    return { item: requireItem(result), replaced: result.replaced === true };
  }

  async list(_sessionId: string, state?: InboxItemState): Promise<InboxItemSummary[]> {
    const result = await this.request(MAIN_AGENT_SESSION_ID, { op: "list", ...(state ? { state } : {}) });
    return (result.items ?? []).filter((item) => this.owns(item));
  }

  async read(_sessionId: string, itemId: string): Promise<InboxItem> {
    const item = requireItem(await this.request(MAIN_AGENT_SESSION_ID, { op: "read", itemId }));
    // The same answer as for an id that does not exist: a run learns nothing about the rest of the inbox.
    if (!this.owns(item)) throw new InboxRequestError("inboxNotFound", `No inbox item ${itemId} from this scheduled job.`);
    return item;
  }

  async markDone(): Promise<InboxItem> {
    throw new InboxRequestError("inboxInvalid", "A scheduled job's run cannot mark inbox items handled; only the user does.");
  }

  private owns(item: InboxItemSummary): boolean {
    return item.source.kind === "cron" && item.source.cronJobId === this.jobId;
  }
}

function requireItem(result: InboxAgentResult): InboxItem {
  if (!result.item) throw new InboxRequestError("inboxFailed", "The inbox answered without the item.");
  return result.item;
}
