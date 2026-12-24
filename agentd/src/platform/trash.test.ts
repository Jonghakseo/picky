import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { moveToTrash } from "./trash.js";

/** A computer whose trash command does as told. */
function computer(options: { succeeds?: boolean; moves?: boolean } = {}) {
  const calls: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
  let isThere = true;
  return {
    calls,
    exists: async () => isThere,
    run: async (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => {
      calls.push({ file, args, env });
      isThere = !(options.moves ?? true);
      return options.succeeds ?? true;
    },
  };
}

describe("moving a file to the trash", () => {
  it("asks macOS with the path as an argument of its own", async () => {
    const mac = computer();
    expect(await moveToTrash('/Users/kim/a "b" $(c).csv', { platform: "darwin", ...mac })).toBe(true);
    expect(mac.calls[0]!.file).toBe("/usr/bin/osascript");
    expect(mac.calls[0]!.args.at(-1)).toBe('/Users/kim/a "b" $(c).csv');
  });

  it("asks Windows PowerShell with the path outside the script, and without PowerShell 7's module path", async () => {
    const windows = computer();
    const file = "C:\\Users\\김지원\\it's $(x).csv";
    expect(await moveToTrash(file, { platform: "win32", env: { SystemRoot: "C:\\Windows", PSModulePath: "C:\\pwsh" }, ...windows })).toBe(true);
    const { file: program, args, env } = windows.calls[0]!;
    expect(program).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    const script = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
    expect(script).toContain("SendToRecycleBin");
    expect(script).not.toContain("김지원");
    expect(Object.values(env)).toContain(file);
    expect(env).not.toHaveProperty("PSModulePath");
  });

  it("says no when the command failed, when the file is still there, and where there is no trash", async () => {
    expect(await moveToTrash("/a.csv", { platform: "darwin", ...computer({ succeeds: false, moves: false }) })).toBe(false);
    expect(await moveToTrash("/a.csv", { platform: "darwin", ...computer({ moves: false }) })).toBe(false);
    const linux = computer();
    expect(await moveToTrash("/a.csv", { platform: "linux", ...linux })).toBe(false);
    expect(await moveToTrash("a.csv", { platform: "darwin", ...linux })).toBe(false);
    expect(linux.calls).toEqual([]);
  });

  // Only where nobody's own trash is filled by a test run.
  it.runIf(process.platform === "win32")("moves a real file into the Recycle Bin", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "picky-trash-"));
    const file = path.join(folder, "비밀번호 it's (1).csv");
    writeFileSync(file, "url,password\n");
    try {
      expect(await moveToTrash(file)).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(await moveToTrash(file)).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);
});
