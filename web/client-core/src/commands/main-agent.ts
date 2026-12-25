/** The main agent's own questions to the daemon (`page/protocol-main-agent.ts`). */
import type { CommandName } from "../page/protocol";
import type { AutomaticTaskModels } from "../page/protocol-main-agent";
import { Nothing, type Rows } from "./context";
import { daemonAnswer } from "./daemon-answer";

export const MAIN_AGENT_ROWS: Rows<Extract<CommandName, "main.taskModels">> = {
  "main.taskModels": {
    args: Nothing,
    run: async (_args, context, signal) => {
      const { automatic } = await daemonAnswer(context, { type: "getMainTaskModelPresets" }, { reply: "mainTaskModelPresets", signal });
      return { automatic: (automatic as AutomaticTaskModels | undefined) ?? null };
    },
  },
};
