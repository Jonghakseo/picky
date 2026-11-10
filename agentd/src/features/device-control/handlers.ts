import type { WebSocket } from "ws";
import type { PickyCliCallerContext } from "../../domain/picky-cli-context.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import type { DeviceControlBroker } from "./device-control-broker.js";
import { DEVICE_CONTROL_DEFAULT_DURATION_MS, type DeviceControlCaller, type DeviceControlRequest } from "./schema.js";

export type DeviceControlCommandType = "runDeviceControl" | "getDeviceControlStatus" | "completeDeviceControl";

/**
 * What the device-control slice needs from the server: the requesting socket, the
 * broker that round-trips to the Picky app, a way to confirm a CLI caller context
 * with the daemon that owns the session, a way to name that session and number its current task,
 * and whether the session's current turn came from the phone.
 */
export interface DeviceControlFeatureContext {
  socket: WebSocket;
  deviceControl: Pick<DeviceControlBroker, "request" | "complete" | "appConnected">;
  /** Throws when the context does not name a live session of this daemon (`validatePickyCliContext`). */
  validateCallerContext: (context: PickyCliCallerContext) => void;
  /** The session's title, when this daemon knows it. Sent with the request; the app no longer shows it in a card (design 8.10). */
  sessionLabel: (sessionId: string) => string | undefined;
  /** The caller session's current task number (`pickyCliCallerTurn`); `undefined` before its first run. */
  callerTurn: (context: PickyCliCallerContext) => number | undefined;
  /**
   * True while the session's current turn was started from the phone. Only the main agent can tell today
   * (a phone follow-up to a Pickle looks like a desktop one); Pickles answer false.
   */
  isRemoteTurn: (sessionId: string) => boolean;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export function deviceControlCommandHandlers(ctx: DeviceControlFeatureContext): CommandHandlersFor<DeviceControlCommandType> {
  return {
    runDeviceControl: async (command) => {
      const request: DeviceControlRequest = {
        version: 1,
        caller: resolveCaller(ctx, command.callerContext, command.parentSessionId),
        steps: command.request.steps,
        limits: { maxDurationMs: command.request.limits?.maxDurationMs ?? DEVICE_CONTROL_DEFAULT_DURATION_MS },
      };
      // When the client that started this run goes away, nobody is waiting for it: have the app stop it.
      const clientGone = new AbortController();
      const onClose = () => clientGone.abort();
      ctx.socket.once("close", onClose);
      let result;
      try {
        result = await ctx.deviceControl.request(request, clientGone.signal);
      } finally {
        ctx.socket.off("close", onClose);
      }
      ctx.send(ctx.socket, { type: "deviceControlResult", commandId: command.id, result });
    },
    getDeviceControlStatus: (command) => {
      ctx.send(ctx.socket, { type: "deviceControlStatus", commandId: command.id, appConnected: ctx.deviceControl.appConnected() });
    },
    completeDeviceControl: (command) => ctx.deviceControl.complete(ctx.socket, command),
  };
}

/**
 * The caller is decided here, never by the client. A CLI run that carries a context this daemon
 * confirms is a desktop caller named after its session, or a remote one while that session's current turn came
 * from the phone (the app then poses a `confirm` question through the main agent's question instead of its own panel);
 * anything else is external and carries no label or turn, only the parent session hint the CLI read (a Pickle's
 * subagent), which the app may use to name the window. The turn is the session's own count of agent runs, never a
 * client's claim.
 */
function resolveCaller(ctx: DeviceControlFeatureContext, callerContext: PickyCliCallerContext | undefined, parentSessionId: string | undefined): DeviceControlCaller {
  if (!callerContext) return { surface: "cli", origin: "external", ...(parentSessionId ? { parentSessionId } : {}) };
  ctx.validateCallerContext(callerContext);
  const label = ctx.sessionLabel(callerContext.sessionId);
  const turn = ctx.callerTurn(callerContext);
  const origin = ctx.isRemoteTurn(callerContext.sessionId) ? "remote" : "desktop";
  return { surface: "cli", origin, sessionId: callerContext.sessionId, ...(label ? { label } : {}), ...(turn ? { turn } : {}) };
}
