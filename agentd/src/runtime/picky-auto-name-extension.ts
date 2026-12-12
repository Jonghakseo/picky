import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { PICKLE_TITLE_MAX_EARLIER_MESSAGES, type PickleTitleSource } from "../domain/pickle-title.js";
import { logAgentd } from "../local-log.js";

export const PICKY_AUTO_NAME_EXTENSION_NAME = "picky-auto-name";

/**
 * Names an unnamed Pickle from the message that starts its first turn (Settings > Pickle names). It replaces the user-installed
 * auto-name extension inside Picky: the primary owns the on/off setting and the model, so the name comes from there.
 * When that message does not say what the work is yet ("hi", "you know X?"), the next user turn asks again with it as context.
 *
 * It only sets the Pi session's name. Picky's title follows that name through the session-info event, which already leaves a
 * title the user gave alone. A session that already has a name (a handoff title, `/name`, an earlier answer) is never asked
 * about again. A failed attempt is logged and tried again on the next turn, like the extension it replaces.
 */
export function createPickyAutoNameExtension(source: PickleTitleSource, sessionId: string): InlineExtension {
  let inFlight = false;
  /** User messages already asked about that gave no name, oldest first. */
  let earlier: string[] = [];
  return {
    name: PICKY_AUTO_NAME_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      pi.on("before_agent_start", (event) => {
        // A turn a custom message starts (a delivered completion, a scheduled job) says nothing the user asked.
        if (event.messageType !== "user" || inFlight || pi.getSessionName()) return undefined;
        const message = event.prompt.trim();
        if (!message) return undefined;
        inFlight = true;
        const context = earlier;
        const remember = (): void => { earlier = [...context, message].slice(-PICKLE_TITLE_MAX_EARLIER_MESSAGES); };
        // The turn does not wait for a name.
        void source.suggest(message, undefined, context).then(
          (suggestion) => {
            if (!("title" in suggestion)) {
              if (suggestion.skipped === "unclear") {
                remember();
                logAgentd("pickle auto name deferred", { sessionId, earlierMessages: context.length + 1 });
              }
              return;
            }
            if (pi.getSessionName()) return; // named while the model was writing (`/name`, a rename)
            pi.setSessionName(suggestion.title);
            logAgentd("pickle auto name applied", { sessionId, titleChars: suggestion.title.length });
          },
          (error: unknown) => {
            remember();
            logAgentd("pickle auto name failed", { sessionId, error: error instanceof Error ? error.message : String(error) });
          },
        ).finally(() => { inFlight = false; });
        return undefined;
      });
    },
  };
}
