import childProcess, { execFile as importedExecFile, spawn as importedSpawn } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hideChildWindowsByDefault } from "./hidden-child-windows.js";

const done = (): void => {};

/** A stand-in for `node:child_process` that records what Node would be given. */
function recorder(platform: NodeJS.Platform = "win32") {
  const calls: unknown[][] = [];
  const start = () => (...args: unknown[]) => { calls.push(args); };
  const execFile = Object.assign(start(), { [promisify.custom]: async (...args: unknown[]) => { calls.push(args); } });
  const module = { spawn: start(), spawnSync: start(), execFile, execFileSync: start(), exec: start(), execSync: start(), fork: start() };
  const sync = vi.fn();
  hideChildWindowsByDefault({ platform, module, sync });
  return { module, calls, sync };
}

describe("a program started without saying whether its window shows", () => {
  it.each<[string, unknown[], unknown[]]>([
    ["no arguments", ["git"], ["git", { windowsHide: true }]],
    ["arguments only", ["git", ["status"]], ["git", ["status"], { windowsHide: true }]],
    ["arguments and options", ["git", ["status"], { cwd: "C:\\work" }], ["git", ["status"], { cwd: "C:\\work", windowsHide: true }]],
    ["options only", ["git", { cwd: "C:\\work" }], ["git", { cwd: "C:\\work", windowsHide: true }]],
    ["a callback only", ["git", done], ["git", { windowsHide: true }, done]],
    ["everything", ["git", ["status"], { cwd: "C:\\work" }, done], ["git", ["status"], { cwd: "C:\\work", windowsHide: true }, done]],
    ["empty places", ["git", undefined, { cwd: "C:\\work" }], ["git", { cwd: "C:\\work", windowsHide: true }]],
    ["null for the arguments", ["git", null, null, done], ["git", { windowsHide: true }, done]],
    ["an option left undefined", ["git", [], { windowsHide: undefined }], ["git", [], { windowsHide: true }]],
  ])("is hidden: %s", (_case, given, expected) => {
    const { module, calls } = recorder();
    module.spawn(...given);
    expect(calls).toEqual([expected]);
  });

  it("is hidden whichever function starts it, promisified ones too", async () => {
    const { module, calls } = recorder();
    for (const start of Object.values(module)) start("git", { cwd: "C:\\work" });
    await promisify(module.execFile)("git", ["status"]);
    expect(calls).toHaveLength(8);
    for (const call of calls) expect(call.at(-1)).toMatchObject({ windowsHide: true });
  });
});

it("keeps the window of a caller that asked for it", () => {
  const { module, calls } = recorder();
  module.spawn("winver.exe", [], { windowsHide: false });
  expect(calls).toEqual([["winver.exe", [], { windowsHide: false }]]);
});

it("changes nothing outside Windows", () => {
  const { module, calls, sync } = recorder("darwin");
  module.spawn("git", ["status"]);
  expect(calls).toEqual([["git", ["status"]]]);
  expect(sync).not.toHaveBeenCalled();
});

describe("in the real module", () => {
  const originals = { ...childProcess };
  afterEach(() => {
    Object.assign(childProcess, originals);
    syncBuiltinESMExports();
  });

  it("reaches code that imported the functions by name before the call, once, and programs still run", async () => {
    const seen: unknown[][] = [];
    const realSpawn = childProcess.spawn;
    childProcess.spawn = ((...args: Parameters<typeof realSpawn>) => { seen.push(args); return realSpawn(...args); }) as typeof realSpawn;
    hideChildWindowsByDefault({ platform: "win32" });
    hideChildWindowsByDefault({ platform: "win32" });

    // As a library does it: a named import, and nothing about windows.
    const code = await new Promise((resolve) => importedSpawn(process.execPath, ["-e", "process.exit(7)"], { stdio: "ignore" }).on("exit", resolve));
    const { stdout } = await promisify(importedExecFile)(process.execPath, ["-p", "6 * 7"]);

    expect(code).toBe(7);
    expect(stdout.trim()).toBe("42");
    expect(seen[0]?.[2]).toEqual({ stdio: "ignore", windowsHide: true });
  });
});
