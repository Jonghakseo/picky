import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import { logAgentd } from "../../local-log.js";
import {
  DEVICE_CONTROL_APPROVAL_WAIT_MS,
  DeviceControlRunResultSchema,
  type DeviceControlRequest,
  type DeviceControlRunResult,
  type DeviceControlStepResult,
} from "./schema.js";

export type DeviceControlAppEvent =
  | { type: "deviceControlRequested"; requestId: string; request: DeviceControlRequest }
  | { type: "deviceControlCancelled"; requestId: string }
  | { type: "deviceControlTurnEnded"; sessionId: string };

interface DeviceControlPending {
  resolve: (result: DeviceControlRunResult) => void;
  timer: NodeJS.Timeout;
  request: DeviceControlRequest;
  /** Only this recipient app socket may complete the request. */
  app: WebSocket;
}

interface DeviceControlBrokerDependencies {
  firstDeviceControlApp: () => WebSocket | undefined;
  send: (ws: WebSocket, event: DeviceControlAppEvent) => void;
}

/**
 * Owns the pending device-control round trips and their recipient provenance.
 *
 * Mirrors `SettingsControlBroker`: the daemon asks the one socket that registered
 * `deviceControl` and waits for that same socket to answer. Unlike settings, a
 * run never rejects. Every way it can fail to reach the executor (no app, the app
 * disconnecting, a timeout, a malformed answer) is a `DeviceControlRunResult`,
 * because callers print and exit on the result's status.
 */
export class DeviceControlBroker {
  private pendingRequests = new Map<string, DeviceControlPending>();
  /** Sessions that asked for a run since their turn last ended: only their turn's end is worth telling the app. */
  private sessionsWithRuns = new Set<string>();

  constructor(private readonly dependencies: DeviceControlBrokerDependencies) {}

  appConnected(): boolean {
    return this.dependencies.firstDeviceControlApp() !== undefined;
  }

  /**
   * `signal` aborts when the client that asked for the run goes away: the app is told to stop, and
   * the caller (already gone) gets the stopped result it will never read.
   */
  request(request: DeviceControlRequest, signal?: AbortSignal): Promise<DeviceControlRunResult> {
    const app = this.dependencies.firstDeviceControlApp();
    if (!app) return Promise.resolve(appUnavailable(request, "The Picky app is not connected."));

    const requestId = `device-control-${randomUUID()}`;
    if (request.caller.sessionId) this.sessionsWithRuns.add(request.caller.sessionId);
    return new Promise<DeviceControlRunResult>((resolve) => {
      const timer = setTimeout(() => this.cancel(requestId, timedOut(request)), request.limits.maxDurationMs + DEVICE_CONTROL_APPROVAL_WAIT_MS);
      this.pendingRequests.set(requestId, { resolve, timer, request, app });
      this.dependencies.send(app, { type: "deviceControlRequested", requestId, request });
      if (signal?.aborted) {
        this.cancel(requestId, timedOut(request));
      } else {
        signal?.addEventListener("abort", () => this.cancel(requestId, timedOut(request)), { once: true });
      }
    });
  }

  /**
   * The caller session's turn was cancelled (the main agent's cancel, a Pickle's abort): stop every run that session
   * still has in flight and tell the app. This reaches runs a killed shell can no longer cancel, such as one started
   * by a background bash job. Other sessions' runs and external callers' runs are untouched.
   */
  cancelSession(sessionId: string): void {
    for (const [requestId, pending] of [...this.pendingRequests]) {
      if (pending.request.caller.sessionId === sessionId) this.cancel(requestId, cancelled(pending.request));
    }
    this.sessionTurnEnded(sessionId);
  }

  /**
   * The session's turn ended (finished, failed, stopped, or waiting for the user): it will send no further step for
   * now, so the app stops showing the operated window as waiting for one (design 8.12). Sent only for a session
   * that ran device control during that turn, and at most once per turn.
   */
  sessionTurnEnded(sessionId: string): void {
    if (!this.sessionsWithRuns.delete(sessionId)) return;
    const app = this.dependencies.firstDeviceControlApp();
    if (app) this.dependencies.send(app, { type: "deviceControlTurnEnded", sessionId });
  }

  /** Ends a run the daemon no longer waits for, and tells the app to stop it. A no-op once it has ended. */
  private cancel(requestId: string, result: DeviceControlRunResult): void {
    const pending = this.pendingRequests.get(requestId);
    if (!pending) return;
    this.pendingRequests.delete(requestId);
    clearTimeout(pending.timer);
    this.dependencies.send(pending.app, { type: "deviceControlCancelled", requestId });
    pending.resolve(result);
  }

  complete(ws: WebSocket, command: { requestId: string; result?: unknown }): void {
    const pending = this.pendingRequests.get(command.requestId);
    if (!pending) {
      // The run ended here already (deadline, client gone, app disconnect): the app's late answer has nobody to go to.
      logAgentd("ignored late device control completion", { requestId: command.requestId });
      return;
    }
    if (pending.app !== ws) {
      logAgentd("ignored device control completion from non-recipient app socket", { requestId: command.requestId });
      return;
    }
    this.pendingRequests.delete(command.requestId);
    clearTimeout(pending.timer);
    const parsed = DeviceControlRunResultSchema.safeParse(command.result);
    if (parsed.success) {
      pending.resolve(parsed.data);
      return;
    }
    const issue = parsed.error.issues[0];
    const where = issue ? ` at ${issue.path.join(".") || "result"}: ${issue.message}` : "";
    logAgentd("device control result rejected", { requestId: command.requestId, detail: where.trim() });
    pending.resolve(appUnavailable(pending.request, `The Picky app sent a result Picky could not read${where}.`));
  }

  rejectAll(): void {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.resolve(appUnavailable(pending.request, "The Picky app connection closed."));
    }
    this.pendingRequests.clear();
  }

  rejectForApp(ws: WebSocket): void {
    for (const [requestId, pending] of this.pendingRequests) {
      if (pending.app !== ws) continue;
      clearTimeout(pending.timer);
      pending.resolve(appUnavailable(pending.request, "The Picky app disconnected before the run finished."));
      this.pendingRequests.delete(requestId);
    }
  }
}

/** A run the daemon answers itself, before anything reaches the app. `next` says why, so the caller can tell the user. */
export function refusedDeviceRun(request: DeviceControlRequest, next: DeviceControlStepResult["next"], detail: string): DeviceControlRunResult {
  const step: DeviceControlStepResult = {
    index: 0,
    op: request.steps[0]?.op ?? "run",
    dispatched: false,
    effect: "refused",
    evidence: "request_refused",
    retrySafe: true,
    next,
    elapsedMs: 0,
    detail,
  };
  return { status: "refused", steps: [step] };
}

function appUnavailable(request: DeviceControlRequest, detail: string): DeviceControlRunResult {
  return refusedDeviceRun(request, "app_unavailable", detail);
}

/** The caller's turn was cancelled, so the app was told to stop. How far it got is unknown, and nobody is waiting for the answer. */
function cancelled(request: DeviceControlRequest): DeviceControlRunResult {
  const step: DeviceControlStepResult = {
    index: 0,
    op: request.steps[0]?.op ?? "run",
    dispatched: false,
    effect: "partial",
    retrySafe: false,
    next: "cancelled",
    elapsedMs: 0,
    detail: "The turn that started this run was cancelled. Part of the run may have happened.",
  };
  return { status: "stopped", steps: [step] };
}

/** The run was handed to the app and nothing came back. Whether it started is unknown, so a retry is not safe. */
function timedOut(request: DeviceControlRequest): DeviceControlRunResult {
  const step: DeviceControlStepResult = {
    index: 0,
    op: request.steps[0]?.op ?? "run",
    dispatched: false,
    effect: "partial",
    retrySafe: false,
    next: "observe_before_retry",
    elapsedMs: request.limits.maxDurationMs + DEVICE_CONTROL_APPROVAL_WAIT_MS,
    detail: "The Picky app did not answer in time. Part of the run may have happened.",
  };
  return { status: "stopped", steps: [step] };
}
