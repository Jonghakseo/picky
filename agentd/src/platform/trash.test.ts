import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { moveToTrash, trashCommand } from "./trash.js";

describe("the command that moves a file to the trash", () => {
  it("is the Mac's own file manager call, with the path outside the script", () => {
    const { command, args, env } = trashCommand("/a/it's \"here\"/skills/x", "darwin", { HOME: "/h" });
    expect([command, args.slice(0, 3)]).toEqual(["/usr/bin/osascript", ["-l", "JavaScript", "-e"]]);
    expect(args[3]).toContain("trashItemAtURLResultingItemURLError");
    expect(args[3]).not.toContain("here");
    expect(env).toEqual({ HOME: "/h", PICKY_TRASH_PATH: "/a/it's \"here\"/skills/x" });
  });

  it("is Windows PowerShell on Windows, by its full path, within the limit of a command line", () => {
    const file = "C:\\Users\\\uD55C\uAE00\\skills\\R&D 100%";
    const { command, args, env } = trashCommand(file, "win32", { SystemRoot: "D:\\Win", PSModulePath: "C:\\seven", PATH: "C:\\bin" });
    expect(command).toBe("D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(env).toEqual({ SystemRoot: "D:\\Win", PATH: "C:\\bin", PICKY_TRASH_PATH: file });
    expect([command, ...args].join(" ").length).toBeLessThan(32_000);
    const script = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
    expect(script).toContain("[PickyTrash]::Move($env:PICKY_TRASH_PATH)");
    expect(script).not.toContain("R&D");
  });

  it("does not exist elsewhere, and nothing is deleted instead", async () => {
    expect(() => trashCommand("/a/skills/x", "linux")).toThrow("cannot move files to the trash");
    await expect(moveToTrash("/a/skills/x", { platform: "linux" })).rejects.toThrow("cannot move files to the trash");
  });

  it("says why Windows refused, whatever code page the console has", async () => {
    const stderr = `failure ${Buffer.from("\uD734\uC9C0\uD1B5\uC774 \uC5C6\uC5B4\uC694").toString("base64")}`;
    await expect(moveToTrash("C:\\skills\\x", { platform: "win32", run: () => Promise.reject(Object.assign(new Error("exit 1"), { stderr })) })).rejects.toThrow("\uD734\uC9C0\uD1B5\uC774 \uC5C6\uC5B4\uC694");
    await expect(moveToTrash("C:\\skills\\x", { platform: "win32", run: () => Promise.reject(new Error("no PowerShell")) })).rejects.toThrow("no PowerShell");
  });
});

// The real Recycle Bin. Not run on a Mac, where it would fill the user's Trash.
describe.runIf(process.platform === "win32")("the Recycle Bin", () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "picky-trash-")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  /** The records of this user's Recycle Bin that name a file below `root`: each `$I...` holds the old path in UTF-16. */
  async function recycled(): Promise<{ record: string; original: string }[]> {
    const bin = path.join(path.parse(root).root, "$Recycle.Bin");
    const found: { record: string; original: string }[] = [];
    for (const owner of await readdir(bin)) {
      for (const name of await readdir(path.join(bin, owner)).catch(() => [])) {
        if (!name.startsWith("$I")) continue;
        const record = path.join(bin, owner, name);
        const original = (await readFile(record)).subarray(28).toString("utf16le").replace(/\0.*$/s, "");
        if (original.toLowerCase().includes(path.basename(root).toLowerCase())) found.push({ record, original });
      }
    }
    return found;
  }

  // parity: P09-073, P19-178
  it("takes a folder with everything in it, and a file", async () => {
    const folder = path.join(root, "skills", "R&D 100% \uD55C\uAE00");
    await mkdir(path.join(folder, "deep"), { recursive: true });
    await writeFile(path.join(folder, "deep", "SKILL.md"), "kept");
    const file = path.join(root, "one.ts");
    await writeFile(file, "x");
    await moveToTrash(folder);
    await moveToTrash(file);
    expect([existsSync(folder), existsSync(file)]).toEqual([false, false]);
    const records = await recycled();
    expect(records.map(({ original }) => path.basename(original)).sort()).toEqual([path.basename(folder), "one.ts"].sort());
    const kept = records.find(({ original }) => original.endsWith(path.basename(folder)))!.record.replace("$I", "$R");
    expect(await readFile(path.join(kept, "deep", "SKILL.md"), "utf8")).toBe("kept");
    for (const { record } of records) for (const item of [record, record.replace("$I", "$R")]) await rm(item, { recursive: true, force: true });
  }, 90_000);

  it("rejects for a file that is not there", async () => {
    await expect(moveToTrash(path.join(root, "gone"))).rejects.toThrow();
  }, 60_000);

  it("refuses a network folder, which has no Recycle Bin, and deletes nothing", async (context) => {
    const file = path.join(root, "one.ts");
    await writeFile(file, "x");
    const share = `\\\\localhost\\${file.replace(":", "$")}`;
    if (!existsSync(share)) return context.skip("this account cannot open its own drive as a share");
    await expect(moveToTrash(share)).rejects.toThrow();
    expect(existsSync(file)).toBe(true);
  }, 60_000);
});
