/** Every line of a table of copy, the ones that take something with names no table has. A line that depends on a number or a state is there in each form. */
type Line = string | ((...args: never[]) => string);

const STATUS = [false, true].map((on) => ({ mac: on, mainBusy: on, queued: on ? 2 : 0, question: on, running: 1, waiting: 0, remoteLocked: on }));
const NUMBERED = new Set(["messengerRestarted", "stopped", "inboxAttachments", "questionStep", "partLabel", "deadline"]);

export function everySentence(copy: Record<string, unknown>): Record<string, string | string[]> {
  return Object.fromEntries(Object.entries(copy as Record<string, Line>).map(([key, line]) => {
    if (typeof line === "string") return [key, line];
    const say = line as (...args: unknown[]) => string;
    if (key === "status") return [key, STATUS.map((status) => say(status))];
    if (key === "pairingCode") return [key, say("<Mac1>", 10)];
    if (NUMBERED.has(key)) return [key, [0, 1, 2].map((count) => say(count, 3))];
    return [key, say("<Mac1>", "<Mac2>", "<Mac3>")];
  }));
}
