/** Which of the remembered folders are still there. A page may ask about those only: it cannot look around on the disk with it. */
import { stat } from "node:fs/promises";
import { z } from "zod";
import type { CommandArgs, CommandValue } from "../page/protocol";
import type { CommandContext } from "./context";

export const FOLDER_EXIST_ROWS = {
  "folders.exist": {
    args: z.object({ cwds: z.array(z.string().max(4_096)).max(200) }),
    run: async ({ cwds }: CommandArgs<"folders.exist">, context: { dock: { state(): Pick<ReturnType<CommandContext["dock"]["state"]>, "folders"> } }): Promise<CommandValue<"folders.exist">> => {
      const { pinned, recent, frequent } = context.dock.state().folders;
      const known = new Set([...pinned, ...recent, ...frequent]);
      const found = await Promise.all(cwds.map(async (cwd) => [cwd, known.has(cwd) && await stat(cwd).then((entry) => entry.isDirectory(), () => false)] as const));
      return { exist: Object.fromEntries(found) };
    },
  },
};
