/** Copy for the computer this gateway runs on. On a Mac it is the very table that was given. */
import { computerKind } from "../platform/computer-kind.js";
import { pcWords } from "../remote/computer-words.js";

type Say = (...args: unknown[]) => string;

/** Private characters around the place of a text of the user's, which goes in after the words were changed. */
const SLOT = /\ue000(\d+)\ue001/g;

function sayForPC(say: Say): Say {
  return (...args) => {
    const sentence = say(...args.map((value, index) => (typeof value === "string" ? `\ue000${index}\ue001` : value)));
    return pcWords(sentence).replace(SLOT, (_, index: string) => String(args[Number(index)]));
  };
}

export function forComputer<Copy extends object>(copy: Copy, computer = computerKind()): Copy {
  if (computer === "Mac") return copy;
  return Object.fromEntries(Object.entries(copy).map(([key, line]) => [key, typeof line === "string" ? pcWords(line) : sayForPC(line as Say)])) as Copy;
}
