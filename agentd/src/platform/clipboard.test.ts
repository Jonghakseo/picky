import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { createClipboardWriter } from "./clipboard.js";

function fakeSpawn(exitCode: number) {
  const calls: Array<{ command: string; args: readonly string[]; stdin: string }> = [];
  const start = ((command: string, args: readonly string[]) => {
    const child = new EventEmitter() as EventEmitter & { stdin: PassThrough };
    child.stdin = new PassThrough();
    const call = { command, args, stdin: "" };
    calls.push(call);
    child.stdin.on("data", (chunk: Buffer) => { call.stdin += chunk.toString(); });
    child.stdin.on("finish", () => setImmediate(() => child.emit("exit", exitCode)));
    return child;
  }) as unknown as typeof spawn;
  return { start, calls };
}

describe("the clipboard adapter", () => {
  it("copies on macOS through pbcopy's stdin, never its arguments", async () => {
    const { start, calls } = fakeSpawn(0);
    const errors: Error[] = [];
    createClipboardWriter({ platform: "darwin", spawnProcess: start, onError: (error) => errors.push(error) })!("비밀 아닌 text");
    await new Promise((resolve) => setImmediate(resolve));

    expect(calls).toEqual([{ command: "/usr/bin/pbcopy", args: [], stdin: "비밀 아닌 text" }]);
    expect(errors).toEqual([]);
  });

  it("reports a copy that failed, and has no writer where no adapter exists", async () => {
    const { start } = fakeSpawn(1);
    const errors: Error[] = [];
    createClipboardWriter({ platform: "darwin", spawnProcess: start, onError: (error) => errors.push(error) })!("x");
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(errors.map((error) => error.message)).toEqual(["pbcopy exited with 1"]);
    expect(createClipboardWriter({ platform: "linux" })).toBeUndefined();
  });
});
