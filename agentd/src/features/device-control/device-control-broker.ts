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

type DeviceControlRequestedEvent = { type: "deviceControlRequested"; requestId: string; request: DeviceControlRequest };

interface DeviceControlPending {
  resolve: (result: DeviceControlRunResult) => void;
  timer: NodeJS.Timeout;
  request: DeviceControlRequest;
  /** Only this recipient app socket may complete the request. */
  app: WebSocket;
}

interface DeviceControlBrokerDependencies {
  firstDeviceControlApp: () => WebSocket | undefined;
  send: (ws: WebSocket, event: DeviceControlRequestedEvent) => void;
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

  constructor(private readonly dependencies: DeviceControlBrokerDependencies) {}

  appConnected(): boolean {
    return this.dependencies.firstDeviceControlApp() !== undefined;
  }

  request(request: DeviceControlRequest): Promise<DeviceControlRunResult> {
    const app = this.dependencies.firstDeviceControlApp();
    if (!app) return Promise.resolve(appUnavailable(request, "The Picky app is not connected."));

    const requestId = `device-control-${randomUUID()}`;
    return new Promise<DeviceControlRunResult>((resolve) => {
      const timer = setTimeout(() => {
        const pending = this.pendingRequests.get(requestId);
        if (!pending) return;
        this.pendingRequests.delete(requestId);
        pending.resolve(timedOut(request));
      }, request.limits.maxDurationMs + DEVICE_CONTROL_APPROVAL_WAIT_MS);
      this.pendingRequests.set(requestId, { resolve, timer, request, app });
      this.dependencies.send(app, { type: "deviceControlRequested", requestId, request });
    });
  }

  complete(ws: WebSocket, command: { requestId: string; result?: unknown }): void {
    const pending = this.pendingRequests.get(command.requestId);
    if (!pending) throw new Error(`Unknown device control request: ${command.requestId}`);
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

function appUnavailable(request: DeviceControlRequest, detail: string): DeviceControlRunResult {
  const step: DeviceControlStepResult = {
    index: 0,
    op: request.steps[0]?.op ?? "run",
    dispatched: false,
    effect: "refused",
    evidence: "request_refused",
    retrySafe: true,
    next: "app_unavailable",
    elapsedMs: 0,
    detail,
  };
  return { status: "refused", steps: [step] };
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
