import type { WebSocket } from "ws";
import type { PickleTitleSource } from "../../domain/pickle-title.js";
import type { CommandHandlersFor, EventPayload } from "../slice-contract.js";

export interface PickleTitlesFeatureContext {
  socket: WebSocket;
  /** The primary's naming service. Absent on child daemons. */
  pickleTitles?: PickleTitleSource;
  send: (socket: WebSocket, event: EventPayload) => void;
}

export const PICKLE_TITLES_UNAVAILABLE = "Pickle names are not available on this daemon";

/** A name is worth little after a few seconds: the user is already reading the Pickle. The asking daemon waits a little longer. */
export const PICKLE_TITLE_TIMEOUT_MS = 20_000;

/** Answers the asking socket only. A socket that closes before the answer stops the model call. */
export function pickleTitlesCommandHandlers(ctx: PickleTitlesFeatureContext): CommandHandlersFor<"generatePickleTitle"> {
  return {
    generatePickleTitle: async (command) => {
      const fail = (error: string): EventPayload => ({ type: "pickleTitleResult", commandId: command.id, ok: false, error });
      if (!ctx.pickleTitles) {
        ctx.send(ctx.socket, fail(PICKLE_TITLES_UNAVAILABLE));
        return;
      }
      const abort = new AbortController();
      const onClose = (): void => abort.abort();
      ctx.socket.once("close", onClose);
      const timer = setTimeout(() => abort.abort(), PICKLE_TITLE_TIMEOUT_MS);
      timer.unref?.();
      try {
        const suggestion = await ctx.pickleTitles.suggest(command.message, abort.signal, command.earlier ?? []);
        ctx.send(ctx.socket, { type: "pickleTitleResult", commandId: command.id, ok: true, ...suggestion });
      } catch (error) {
        ctx.send(ctx.socket, fail(abort.signal.aborted ? "The model did not name the Pickle in time." : error instanceof Error && error.message ? error.message : String(error)));
      } finally {
        clearTimeout(timer);
        ctx.socket.off("close", onClose);
      }
    },
  };
}
