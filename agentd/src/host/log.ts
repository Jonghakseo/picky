import type { LogField } from "../local-log.js";

const enabled = process.env.PICKY_AGENTD_LOG !== "0" && process.env.NODE_ENV !== "test";

/**
 * Host lifecycle line on stdout, shaped like `logAgentd`: `<ISO time> picky-host <event> k=v`.
 * Scalar fields only; never pass user text, paths, or tokens.
 */
export function logHost(event: string, fields: Record<string, LogField> = {}): void {
  if (!enabled) return;
  writeHostStdout(formatHostLogLine(event, fields, new Date()));
}

export function formatHostLogLine(event: string, fields: Record<string, LogField>, now: Date): string {
  const suffix = Object.entries(fields)
    .filter((entry): entry is [string, Exclude<LogField, undefined>] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${typeof value === "string" ? JSON.stringify(value) : String(value)}`)
    .join(" ");
  return `${now.toISOString()} picky-host ${event}${suffix ? ` ${suffix}` : ""}`;
}

/** One line on the Host's stdout, which the Swift launcher reads line by line. */
export function writeHostStdout(line: string): void {
  process.stdout.write(`${line}\n`);
}
