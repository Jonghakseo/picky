/** `<support folder>/Logs/shell.log`, beside the Host's logs, so that a feedback report can take it along. Nothing leaves the computer. */
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

export type Log = (event: string, fields?: Record<string, unknown>) => void;

const MAX_BYTES = 5 * 1024 * 1024;

export function fileLog(file: string): Log & { line(text: string): void } {
  let size = 0;
  try {
    mkdirSync(dirname(file), { recursive: true });
    size = statSync(file).size;
  } catch {
    // Not there yet.
  }
  const line = (text: string): void => {
    try {
      if (size > MAX_BYTES) {
        renameSync(file, `${file}.1`);
        size = 0;
      }
      appendFileSync(file, `${text}\n`);
      size += Buffer.byteLength(text) + 1;
    } catch {
      // A full disk must not stop the shell.
    }
  };
  const log: Log = (event, fields = {}) => line(`${new Date().toISOString()} [shell] ${event}${Object.entries(fields).map(([key, value]) => (value === undefined ? "" : ` ${key}=${JSON.stringify(value)}`)).join("")}`);
  return Object.assign(log, { line });
}
