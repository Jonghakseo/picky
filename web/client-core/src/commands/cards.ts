import { z } from "zod";
import type { CommandName } from "../page/protocol";
import { OnSession, type Rows } from "./context";

export const CARD_ROWS: Rows<Extract<CommandName, "ui.keepCard">> = {
  "ui.keepCard": {
    args: OnSession.extend({ planOpen: z.boolean().optional(), laterAt: z.string().max(100).optional(), askedAgain: z.array(z.string().max(200)).max(100).optional(), sending: z.boolean().optional() }),
    run: async ({ sessionId, ...change }, context) => {
      context.cards.keep(sessionId, change);
      return null;
    },
  },
};
