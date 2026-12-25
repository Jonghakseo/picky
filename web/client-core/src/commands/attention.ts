import { z } from "zod";
import type { AttentionCommands } from "../page/protocol-attention";
import { Id, type Rows } from "./context";

export const ATTENTION_ROWS: Rows<keyof AttentionCommands> = {
  "arrival.hover": {
    args: z.object({ display: Id, isOver: z.boolean() }),
    run: async ({ display, isOver }, context) => {
      context.boards.arrivals.hover(display, isOver);
      return null;
    },
  },
  "hub.noteFront": {
    args: z.object({ isFront: z.boolean() }),
    run: async ({ isFront }, context) => {
      context.desktop?.noteHubFront(isFront);
      return null;
    },
  },
};
