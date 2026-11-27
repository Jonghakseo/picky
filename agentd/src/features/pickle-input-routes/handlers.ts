import type { WebSocket } from "ws";
import { PICKLE_INPUT_ROUTE_TIMEOUT_MS, type PickleInputRouteSource } from "../../domain/pickle-input-route.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";

export interface PickleInputRoutesFeatureContext {
  socket: WebSocket;
  /** The primary's deciding service. Absent on child daemons. */
  pickleInputRoutes?: PickleInputRouteSource;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export const PICKLE_INPUT_ROUTES_UNAVAILABLE = "Auto delivery is not available on this daemon";

/** Answers the asking socket only. A socket that closes before the answer stops the model call. */
export function pickleInputRoutesCommandHandlers(ctx: PickleInputRoutesFeatureContext): CommandHandlersFor<"classifyPickleInput"> {
  return {
    classifyPickleInput: async (command) => {
      const fail = (error: string): EventPayload => ({ type: "pickleInputRouteResult", commandId: command.id, ok: false, error });
      if (!ctx.pickleInputRoutes) {
        ctx.send(ctx.socket, fail(PICKLE_INPUT_ROUTES_UNAVAILABLE));
        return;
      }
      const abort = new AbortController();
      const onClose = (): void => abort.abort();
      ctx.socket.once("close", onClose);
      const timer = setTimeout(() => abort.abort(), PICKLE_INPUT_ROUTE_TIMEOUT_MS);
      timer.unref?.();
      try {
        const suggestion = await ctx.pickleInputRoutes.suggest(command.message, command.activity, abort.signal);
        ctx.send(ctx.socket, { type: "pickleInputRouteResult", commandId: command.id, ok: true, ...suggestion });
      } catch (error) {
        ctx.send(ctx.socket, fail(abort.signal.aborted ? "The model did not decide in time." : error instanceof Error && error.message ? error.message : String(error)));
      } finally {
        clearTimeout(timer);
        ctx.socket.off("close", onClose);
      }
    },
  };
}
