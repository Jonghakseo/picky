import type { WebSocket } from "ws";
import type { PickyCliCallerContext } from "../../domain/picky-cli-context.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";
import type { DeviceControlBroker } from "./device-control-broker.js";
import { DEVICE_CONTROL_DEFAULT_DURATION_MS, type DeviceControlCaller, type DeviceControlRequest } from "./schema.js";

export type DeviceControlCommandType = "runDeviceControl" | "getDeviceControlStatus" | "completeDeviceControl";

/** What the approval card names when the CLI ran outside a Picky session (an external Pi, a user's shell). */
export const DEVICE_CONTROL_EXTERNAL_CALLER_LABEL = "Pi 터미널";

/**
 * What the device-control slice needs from the server: the requesting socket, the
 * broker that round-trips to the Picky app, a way to confirm a CLI caller context
 * with the daemon that owns the session, and a way to name that session.
 */
export interface DeviceControlFeatureContext {
  socket: WebSocket;
  deviceControl: Pick<DeviceControlBroker, "request" | "complete" | "appConnected">;
  /** Throws when the context does not name a live session of this daemon (`validatePickyCliContext`). */
  validateCallerContext: (context: PickyCliCallerContext) => void;
  /** The session's title, when this daemon knows it. */
  sessionLabel: (sessionId: string) => string | undefined;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export function deviceControlCommandHandlers(ctx: DeviceControlFeatureContext): CommandHandlersFor<DeviceControlCommandType> {
  return {
    runDeviceControl: async (command) => {
      // The main agent reaches device control through its own tool in a later stage; a CLI run that claims to be it is refused.
      if (command.caller === "mainAgent") throw new Error("Device control is not available through the main agent's CLI.");
      const request: DeviceControlRequest = {
        version: 1,
        caller: resolveCaller(ctx, command.callerContext),
        steps: command.request.steps,
        limits: { maxDurationMs: command.request.limits?.maxDurationMs ?? DEVICE_CONTROL_DEFAULT_DURATION_MS },
      };
      const result = await ctx.deviceControl.request(request);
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
 * confirms is a desktop caller named after its session; anything else is external.
 */
function resolveCaller(ctx: DeviceControlFeatureContext, callerContext: PickyCliCallerContext | undefined): DeviceControlCaller {
  if (!callerContext) return { surface: "cli", origin: "external", label: DEVICE_CONTROL_EXTERNAL_CALLER_LABEL };
  ctx.validateCallerContext(callerContext);
  return {
    surface: "cli",
    origin: "desktop",
    sessionId: callerContext.sessionId,
    label: ctx.sessionLabel(callerContext.sessionId) ?? DEVICE_CONTROL_EXTERNAL_CALLER_LABEL,
  };
}
