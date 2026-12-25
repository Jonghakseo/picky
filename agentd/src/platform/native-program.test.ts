import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkProgram, nativeProgramName } from "./native-program.js";

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), "picky-native-program-")); });
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

function program(version: string, content = version): string {
  const file = path.join(root, version, nativeProgramName("tool"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

describe("linkProgram", () => {
  it.skipIf(process.platform === "win32")("makes a relative symbolic link on POSIX, so the folder can move", async () => {
    const link = path.join(root, "bin", "tool");
    await linkProgram(program("1"), link, "darwin");
    await linkProgram(program("2"), link, "darwin");
    expect(readlinkSync(link)).toBe(path.join("..", "2", "tool"));
    expect(readdirSync(path.dirname(link))).toEqual(["tool"]);
  });

  it("follows the newest version on Windows, and leaves nothing else in the folder", async () => {
    const link = path.join(root, "bin", "tool.exe");
    await linkProgram(program("1"), link, "win32");
    expect(readFileSync(link, "utf8")).toBe("1");
    await linkProgram(program("2"), link, "win32");
    await linkProgram(program("2"), link, "win32");
    expect(readFileSync(link, "utf8")).toBe("2");
    expect(readdirSync(path.dirname(link))).toEqual(["tool.exe"]);
  });

  it("tells a new version of the same size and time from a copy of the old one, which it leaves alone", async () => {
    const link = path.join(root, "bin", "tool.exe");
    const written = new Date("2026-12-01T00:00:00Z");
    // Over the piece that is compared at once, and different only at the very end.
    const content = "x".repeat(2 * 1024 * 1024);
    const [first, second] = [program("1", `${content}1`), program("2", `${content}2`)];
    mkdirSync(path.dirname(link));
    copyFileSync(first, link);
    for (const file of [first, second, link]) utimesSync(file, written, written);
    const copy = statSync(link).ino;

    await linkProgram(first, link, "win32");
    expect(statSync(link).ino).toBe(copy);
    await linkProgram(second, link, "win32");
    expect(readFileSync(link, "utf8").at(-1)).toBe("2");
  });

  it.runIf(process.platform === "win32")("replaces a program that is running, and removes its file once it has ended", async () => {
    const first = path.join(root, "1", "tool.exe");
    mkdirSync(path.dirname(first));
    copyFileSync(process.execPath, first);
    const link = path.join(root, "bin", "tool.exe");
    await linkProgram(first, link);
    const running = spawn(link, ["-e", "console.log('up'); setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "ignore"] });
    await once(running.stdout, "data");
    const second = program("2");

    await linkProgram(second, link);
    expect(readFileSync(link, "utf8")).toBe("2");
    expect(running.exitCode).toBeNull();

    running.kill();
    await once(running, "exit");
    await linkProgram(second, link);
    expect(readdirSync(path.dirname(link))).toEqual(["tool.exe"]);
    // Defender reads the copied program before it may run.
  }, 120_000);
});
