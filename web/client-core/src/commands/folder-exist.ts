/** Which of the remembered folders are still there. A page may ask about those only: it cannot look around on the disk with it. */
import { stat } from "node:fs/promises";
import { z } from "zod";
import type { CommandArgs, CommandValue } from "../page/protocol";
import type { CommandContext } from "./context";

/** A button waits for the answer. Windows takes its time to give up on a network drive that is off. */
const LIMIT_MS = 1_000;

const isFolder = (path: string): Promise<boolean> => stat(path).then((entry) => entry.isDirectory(), () => false);

/** A folder whose drive does not answer in time counts as gone. It is not asked again before it has: each question holds one of Node's few disk threads. */
export function folderExistRows(look: (path: string) => Promise<boolean> = isFolder, limitMs = LIMIT_MS) {
  const waiting = new Map<string, Promise<boolean>>();
  const ask = (path: string): Promise<boolean> => {
    const asked = waiting.get(path) ?? look(path).finally(() => waiting.delete(path));
    waiting.set(path, asked);
    return asked;
  };
  return {
    "folders.exist": {
      args: z.object({ cwds: z.array(z.string().max(4_096)).max(200) }),
      run: async ({ cwds }: CommandArgs<"folders.exist">, context: { dock: { state(): Pick<ReturnType<CommandContext["dock"]["state"]>, "folders"> } }): Promise<CommandValue<"folders.exist">> => {
        const { pinned, recent, frequent } = context.dock.state().folders;
        const known = new Set([...pinned, ...recent, ...frequent]);
        let timer: NodeJS.Timeout | undefined;
        const isLate = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), limitMs); });
        const found = await Promise.all(cwds.map(async (cwd) => [cwd, known.has(cwd) && await Promise.race([ask(cwd), isLate])] as const));
        clearTimeout(timer);
        return { exist: Object.fromEntries(found) };
      },
    },
  };
}

export const FOLDER_EXIST_ROWS = folderExistRows();
