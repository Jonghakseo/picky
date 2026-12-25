/** Which of the remembered folders are still there. A page may ask about those only: it cannot look around on the disk with it. */
import { stat } from "node:fs/promises";
import { win32 } from "node:path";
import { z } from "zod";
import type { CommandArgs, CommandValue } from "../page/protocol";
import type { CommandContext } from "./context";

/** A button waits for the answer. Windows takes its time to give up on a network drive that is off. */
const LIMIT_MS = 1_000;
/** Node has four threads for the whole of client-core's work on files. One that waits for such a drive is not free before Windows gives up. */
const MOST_AT_ONCE = 2;

const isFolder = (path: string): Promise<boolean> => stat(path).then((entry) => entry.isDirectory(), () => false);

/**
 * Asks one folder of a drive at a time, and few drives at once, so that a drive that does not answer holds one thread and keeps no other
 * drive waiting. A folder that was asked and does not answer in time counts as gone; one that never got its turn is left out: it is unknown.
 */
export function folderExistRows(look: (path: string) => Promise<boolean> = isFolder, limitMs = LIMIT_MS) {
  /** By drive, also from earlier questions: what is still waited for. */
  const waiting = new Map<string, { path: string; answer: Promise<boolean> }>();
  const ask = async (path: string, isLate: Promise<false>): Promise<boolean | undefined> => {
    const drive = win32.parse(path).root.toLowerCase();
    for (;;) {
      const held = waiting.get(drive);
      if (held?.path === path) return await Promise.race([held.answer, isLate]);
      if (!held && waiting.size < MOST_AT_ONCE) break;
      const turn = held ? held.answer : Promise.race([...waiting.values()].map(({ answer }) => answer));
      if (!await Promise.race([turn.then(() => true), isLate])) return undefined;
    }
    const answer = look(path).finally(() => waiting.delete(drive));
    waiting.set(drive, { path, answer });
    return await Promise.race([answer, isLate]);
  };
  return {
    "folders.exist": {
      args: z.object({ cwds: z.array(z.string().max(4_096)).max(200) }),
      run: async ({ cwds }: CommandArgs<"folders.exist">, context: { dock: { state(): Pick<ReturnType<CommandContext["dock"]["state"]>, "folders"> } }): Promise<CommandValue<"folders.exist">> => {
        const { pinned, recent, frequent } = context.dock.state().folders;
        const known = new Set([...pinned, ...recent, ...frequent]);
        let timer: NodeJS.Timeout | undefined;
        const isLate = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), limitMs); });
        const found = await Promise.all(cwds.map(async (cwd) => [cwd, known.has(cwd) ? await ask(cwd, isLate) : false] as const));
        clearTimeout(timer);
        return { exist: Object.fromEntries(found.filter((one): one is readonly [string, boolean] => one[1] !== undefined)) };
      },
    },
  };
}

export const FOLDER_EXIST_ROWS = folderExistRows();
