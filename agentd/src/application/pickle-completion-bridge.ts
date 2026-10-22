import { randomUUID } from "node:crypto";
import type { PickyCliCallerContext } from "../domain/picky-cli-context.js";
import type { ExternalPickleCompletionRequest } from "./pickle-completion-coordinator.js";
import type { DockGroup, PickyAgentSession, PickyContextPacket } from "../protocol.js";

export interface AppPickleHandoffRequest {
  context: PickyContextPacket;
  /** Absent for an `empty` Pickle, which names itself. */
  title?: string;
  /** Absent for an `empty` Pickle: nothing is sent to it. */
  instructions?: string;
  /** Create a blank Pickle that waits for the user's first message instead of starting work. */
  empty?: true;
  cwd: string;
}

export interface AppPickleHandoffResult {
  sessionId: string;
  title: string;
  cwd?: string;
}

/**
 * A request to create a Pickle in a child daemon of its own, made to the Host through `pickleCreation`
 * (docs/multi-platform-plan.md 6.7, step 2f). The primary resolves everything the Host cannot: the desktop context and the
 * folder. The notification defaults come from the primary's own core settings, so a caller does not pass them.
 */
export interface PickleCreationRequest {
  context: PickyContextPacket;
  /** Absent for an `empty` Pickle, which names itself. */
  title?: string;
  /** Absent for an `empty` Pickle: nothing is sent to it. */
  instructions?: string;
  /** Create a blank Pickle that waits for the user's first message instead of starting work. */
  empty?: true;
  cwd?: string;
  /** When a client chose them for this Pickle; otherwise the primary reads the new-Pickle defaults from its core settings. */
  notifyMainOnCompletion?: boolean;
  notifyMacOSOnCompletion?: boolean;
}

/** What the Host answers: the Pickle it created, and the session as the child reported it when it reported one (a Pickle made from instructions). */
export interface PickleCreationResult {
  sessionId: string;
  title: string;
  cwd?: string;
  session?: PickyAgentSession;
}

export type AppPickleBridgeRequest =
  | { operation: "listSessions" }
  | { operation: "resolveCaller"; callerContext: PickyCliCallerContext }
  | { operation: "rename"; sessionId: string; title: string; callerContext?: PickyCliCallerContext }
  | { operation: "steer" | "followUp"; sessionId: string; text: string }
  | { operation: "abort"; sessionId: string }
  | { operation: "setArchived"; sessionId: string; archived: boolean; archiveMode?: "continue" | "stopThenArchive" }
  | { operation: "setNotifications"; sessionId: string; notifyMainOnCompletion?: boolean; notifyMacOSOnCompletion?: boolean }
  | { operation: "delete"; sessionId: string }
  | { operation: "manageGroups"; groupAction: "list" | "create" | "addMembers" | "removeMembers" | "removeGroup" | "archiveGroup"; groupId?: string; name?: string; sessionIds?: string[]; archiveMode?: "continue" | "stopThenArchive" }
  | ({
    operation: "notifyMainOfPickleCompletion";
    status?: "completed" | "failed" | "cancelled" | "queued" | "running" | "waiting_for_input" | "blocked";
  } & Omit<ExternalPickleCompletionRequest, "status">);

export interface AppPickleBridgeResult {
  sessions?: PickyAgentSession[];
  groups?: DockGroup[];
  session?: PickyAgentSession;
  delivered?: boolean;
}

export interface PickleCompletionDeliveryTarget {
  deliverMainAgentPickleCompletion(request: ExternalPickleCompletionRequest): Promise<void>;
}

type PendingPickleBridgeRequest<App> = {
  resolve: (result: AppPickleBridgeResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  app: App;
  request: AppPickleBridgeRequest;
};

export interface PickleBridgeRequestCoordinatorDeps<App> {
  firstApp(): App | undefined;
  send(app: App, requestId: string, request: AppPickleBridgeRequest): void;
}

/** Owns app-bridge request lifetimes, including completion delivery round trips. */
export class PickleBridgeRequestCoordinator<App> {
  private readonly pending = new Map<string, PendingPickleBridgeRequest<App>>();

  constructor(private readonly deps: PickleBridgeRequestCoordinatorDeps<App>) {}

  async request(request: AppPickleBridgeRequest, unavailableMessage: string, timeoutMessage: string, timeoutMs = 5_000): Promise<AppPickleBridgeResult> {
    const app = this.deps.firstApp();
    if (!app) throw new Error(unavailableMessage);
    const requestId = `pickle-bridge-${randomUUID()}`;
    return await new Promise<AppPickleBridgeResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(unconfirmedBridgeMessage(request, timeoutMessage)));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer, app, request });
      this.deps.send(app, requestId, request);
    });
  }

  complete(result: { requestId: string; errorMessage?: string; sessions?: PickyAgentSession[]; groups?: DockGroup[]; session?: PickyAgentSession; delivered?: boolean }): void {
    const pending = this.pending.get(result.requestId);
    if (!pending) throw new Error(`Unknown Pickle bridge request: ${result.requestId}`);
    this.pending.delete(result.requestId);
    clearTimeout(pending.timer);
    if (result.errorMessage) {
      pending.reject(new Error(result.errorMessage));
      return;
    }
    if (["abort", "setArchived"].includes(pending.request.operation) && !result.session) {
      pending.reject(new Error("Owner operation result missing; delivery acknowledgement is not settlement")); return;
    }
    if ((pending.request.operation === "abort" || pending.request.operation === "setArchived") && result.session?.id !== pending.request.sessionId) {
      pending.reject(new Error("Owner operation returned a different session")); return;
    }
    if (pending.request.operation === "setArchived" && result.session?.archived !== pending.request.archived) {
      pending.reject(new Error("Owner archive state does not match the completed request")); return;
    }
    const cliError = cliBridgeResultError(pending.request, result);
    if (cliError) { pending.reject(new Error(cliError)); return; }
    pending.resolve({ sessions: result.sessions, groups: result.groups, session: result.session, delivered: result.delivered });
  }

  rejectForApp(app: App, message: string): void {
    for (const [requestId, pending] of this.pending) {
      if (pending.app !== app) continue;
      clearTimeout(pending.timer);
      pending.reject(new Error(unconfirmedBridgeMessage(pending.request, message)));
      this.pending.delete(requestId);
    }
  }

  rejectAll(message: string): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(unconfirmedBridgeMessage(pending.request, message)));
    }
    this.pending.clear();
  }
}

function unconfirmedBridgeMessage(request: AppPickleBridgeRequest, message: string): string {
  return request.operation === "rename"
    ? `${message}. The rename result is unconfirmed; check pickle-list --include-archived before retrying.`
    : message;
}

function cliBridgeResultError(request: AppPickleBridgeRequest, result: AppPickleBridgeResult): string | undefined {
  if (request.operation === "rename"
    && (result.session?.id !== request.sessionId || result.session.title !== request.title || result.session.titleOrigin !== "user")) {
    return "Saved Pickle name does not match the requested change";
  }
  if (request.operation === "resolveCaller"
    && (result.delivered !== true || (request.callerContext.sessionId !== "picky" && result.session?.id !== request.callerContext.sessionId) || !result.groups)) {
    return "Caller identity could not be confirmed";
  }
  if (request.operation === "setNotifications") return notificationResultError(request, result.session);
  return undefined;
}

function notificationResultError(
  request: Extract<AppPickleBridgeRequest, { operation: "setNotifications" }>,
  session: PickyAgentSession | undefined,
): string | undefined {
  if (session?.id !== request.sessionId) return "Owner operation returned a different session";
  const mismatched = (requested: boolean | undefined, saved: boolean | undefined) => requested !== undefined && (saved === true) !== requested;
  if (mismatched(request.notifyMainOnCompletion, session.notifyMainOnCompletion)
    || mismatched(request.notifyMacOSOnCompletion, session.notifyMacOSOnCompletion)) {
    return "Saved notification settings do not match the requested change";
  }
  return undefined;
}

/** Adapts the wire command to the completion coordinator without making the server own admission rules. */
export async function deliverPickleCompletion(
  target: PickleCompletionDeliveryTarget,
  command: ExternalPickleCompletionRequest,
): Promise<void> {
  await target.deliverMainAgentPickleCompletion(command);
}
