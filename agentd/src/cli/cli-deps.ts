import type { EventEnvelope } from "../protocol.js";
import { sliceUtf16Safe } from "../domain/safe-truncate.js";
import type { PickyCliConnection } from "./connection-loader.js";

/** What the `register*Commands` files of the `picky` CLI get from `cli.ts`, so tests can run them in process against a fake daemon. */

export type CliCommandFrame = { type: string; [key: string]: unknown };
export type CliEventMatcher<T> = (event: EventEnvelope, commandId: string) => T | null;

export interface CliSendOptions {
  /** Default: `commandTimeLimitMs`. `null`: no deadline. */
  timeoutMs?: number | null;
}

export interface CliWaitForReplyOptions<Ack> {
  matchAck: CliEventMatcher<Ack>;
  afterAck?: (ack: Ack) => CliCommandFrame | undefined;
  replyFromAck?: (ack: Ack) => string | null;
  matchReply: (event: EventEnvelope, ack: Ack) => string | null;
  ackTimeoutMs?: number;
  replyTimeoutMs?: number;
}

export interface CliDeps {
  /** Sends one command on its own connection, tagged as the main agent's when it is the caller, and resolves with the event `matchEvent` accepts. */
  send<T>(command: CliCommandFrame, matchEvent: CliEventMatcher<T>, options?: CliSendOptions): Promise<T>;
  /** `sendCommandAndWaitForReply` on its own connection, tagged like `send`. */
  sendAndWaitForReply<Ack>(command: CliCommandFrame, options: CliWaitForReplyOptions<Ack>): Promise<{ ack: Ack; replyText: string }>;
  /** The connection file of the running Picky (its version and start time). Throws when Picky is not running. */
  connection(): Promise<PickyCliConnection>;
  /** The call came with `--from-main`. Read at action time: the flag is parsed after the commands are registered. */
  isMainAgent(): boolean;
  run(action: () => Promise<void>): Promise<void>;
  /** Prints the message and exits with `code`. */
  fail(message: string, code: number): never;
  /** Standard input, read to the end. */
  readStdin(): Promise<string>;
  env: NodeJS.ProcessEnv;
  now(): Date;
  write(text: string): void;
  /** Writes one line to standard error: what the command took an argument to mean, without changing its output. */
  note(line: string): void;
}

/** The answer every command the daemon handled without an error ends with. */
export function matchAck(event: EventEnvelope, commandId: string): true | null {
  return event.type === "ack" && event.commandId === commandId ? true : null;
}

export type PickleSessionUpdatedEvent = Extract<EventEnvelope, { type: "pickleSessionUpdated" }>;

export function matchPickleSessionUpdated(event: EventEnvelope, commandId: string): PickleSessionUpdatedEvent | null {
  return event.type === "pickleSessionUpdated" && event.commandId === commandId ? event : null;
}

/** Prints JSON with `schemaVersion: 1` first, or the text lines. */
export function printResult(deps: Pick<CliDeps, "write">, json: boolean | undefined, value: object, lines: string | readonly string[]): void {
  if (json) {
    deps.write(`${JSON.stringify({ schemaVersion: 1, ...value }, null, 2)}\n`);
    return;
  }
  const text = typeof lines === "string" ? lines : lines.join("\n");
  deps.write(text.endsWith("\n") ? text : `${text}\n`);
}

/** Cuts `value` to at most `max` characters, ending in "..." when it was cut. */
export function clip(value: string, max: number): string {
  return value.length <= max ? value : `${sliceUtf16Safe(value, Math.max(0, max - 3))}...`;
}

/** One line: runs of white space become one space. */
export function oneLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}
