import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { joinPathList } from "../../platform/env.js";
import { writeFakeCommand, writeFakeProgram } from "../__tests__/fake-command.js";
import { ProcessRunner } from "../repository/process-runner.js";
import { locateGh, locateGhSync } from "./gh-locator.js";
import { ghBinaryPath, ghLinkPath } from "./gh-paths.js";
import { runCommand } from "./gh-process.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-gh-locator-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A `gh` the user installed in `dir`; the file that starts it. It prints its arguments unless told otherwise. */
const fakeGh = (dir: string, source = 'console.log(["gh", ...process.argv.slice(2)].join(" "));'): string => writeFakeCommand(dir, "gh", source);

const ghOfVersion = (version: string): string => `console.log("gh version ${version} (2024-01-01)");`;

/** A copy in one of Picky's own folders that is only found, never started. */
async function pickyGh(file: string): Promise<string> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "", { mode: 0o755 });
  return file;
}

/** The copy Picky downloaded, which prints `picky-gh` and its arguments when it is run in `root` with `pr` first. */
const runnablePickyGh = (appSupport: string): string =>
  writeFakeProgram(ghBinaryPath(appSupport, "2.103.3"), 'console.log("picky-gh pr list");', { cwd: root, firstArgument: "pr" });

describe("the gh locator", () => {
  it("prefers the PATH, then the extra tool folders, then the copy Picky downloaded", async () => {
    const appSupport = path.join(root, "support");
    const onPath = fakeGh(path.join(root, "shell-bin"));
    const extra = fakeGh(path.join(root, "extra"));
    const picky = await pickyGh(ghBinaryPath(appSupport, "2.103.3"));
    const input = { pathValue: path.dirname(onPath), extraDirectories: [path.dirname(extra)], appSupportDir: appSupport };

    expect(locateGhSync(input)).toEqual({ path: onPath, source: "path" });
    expect(locateGhSync({ ...input, pathValue: "/nowhere" })).toEqual({ path: extra, source: "path" });
    expect(locateGhSync({ ...input, pathValue: "/nowhere", extraDirectories: [] })).toEqual({ path: picky, source: "picky" });
    expect(locateGhSync({ ...input, pathValue: "/nowhere", extraDirectories: [], appSupportDir: undefined })).toBeUndefined();
  });

  it("calls a Homebrew folder Homebrew, and takes the newest of several Picky copies", async () => {
    const appSupport = path.join(root, "support");
    await pickyGh(ghBinaryPath(appSupport, "2.99.0"));
    const newest = await pickyGh(ghBinaryPath(appSupport, "2.103.3"));
    expect(locateGhSync({ pathValue: undefined, extraDirectories: [], appSupportDir: appSupport })).toEqual({ path: newest, source: "picky" });

    const brew = fakeGh(path.join(root, "opt", "homebrew", "Cellar", "gh", "2.99.0", "bin"));
    expect(locateGhSync({ pathValue: path.dirname(brew), extraDirectories: [] })?.source).toBe("homebrew");
  });

  it("finds Picky's copy through the stable link folder the runtimes put on their PATH", async () => {
    const appSupport = path.join(root, "support");
    const link = await pickyGh(ghLinkPath(appSupport));
    expect(locateGhSync({ pathValue: path.dirname(link), extraDirectories: [], appSupportDir: appSupport })).toEqual({ path: link, source: "picky" });
  });

  it("passes over a user's gh too old to report its login status for Picky's copy, and keeps one whose version is new enough or unknown", async () => {
    const appSupport = path.join(root, "support");
    const old = fakeGh(path.join(root, "old"), ghOfVersion("2.45.0"));
    const current = fakeGh(path.join(root, "current"), ghOfVersion("2.81.0"));
    const unknown = fakeGh(path.join(root, "unknown"), "process.exit(1);");
    const picky = await pickyGh(ghBinaryPath(appSupport, "2.103.3"));
    const input = { pathValue: path.dirname(old), extraDirectories: [], appSupportDir: appSupport };

    expect(locateGhSync(input)).toEqual({ path: picky, source: "picky" });
    expect(locateGhSync({ ...input, appSupportDir: undefined })).toBeUndefined();
    expect(locateGhSync({ ...input, pathValue: joinPathList([path.dirname(old), path.dirname(current)]) })).toEqual({ path: current, source: "path" });
    expect(locateGhSync({ ...input, pathValue: path.dirname(unknown) })).toEqual({ path: unknown, source: "path" });

    const readVersionOutput = async (ghPath: string): Promise<string | undefined> => {
      if (ghPath === picky) return "gh version 2.103.3 (2026-10-01)\n";
      const result = await runCommand(ghPath, ["--version"], { timeoutMs: 5_000 });
      return result.exitCode === 0 ? result.stdout : undefined;
    };
    const env = { PATH: path.dirname(old) };
    expect(await locateGh({ env, extraDirectories: [], appSupportDir: appSupport, readVersionOutput })).toEqual({
      tool: { path: picky, source: "picky", version: "2.103.3" },
      passedOver: { path: old, version: "2.45.0" },
    });
    expect(await locateGh({ env, extraDirectories: [], appSupportDir: path.join(root, "none"), readVersionOutput })).toEqual({ tool: undefined, passedOver: { path: old, version: "2.45.0" } });
  });

  it("reports the version `gh --version` printed, and none when it cannot be read", async () => {
    const onPath = fakeGh(path.join(root, "bin"));
    const env = { PATH: path.dirname(onPath) };
    const found = await locateGh({ env, extraDirectories: [], readVersionOutput: async () => "gh version 2.99.0 (2026-10-01)\nhttps://github.com/cli/cli/releases/tag/v2.99.0\n" });
    expect(found).toEqual({ tool: { path: onPath, source: "path", version: "2.99.0" } });
    const unknown = await locateGh({ env, extraDirectories: [], readVersionOutput: async () => { throw new Error("boom"); } });
    expect(unknown).toEqual({ tool: { path: onPath, source: "path" } });
  });
});

describe.runIf(process.platform === "win32")("the gh locator on Windows", () => {
  it("does not take a file without a program's extension, such as the shell script beside a `.cmd` shim", async () => {
    const dir = path.join(root, "npm");
    await pickyGh(path.join(dir, "gh"));
    expect(locateGhSync({ pathValue: dir, extraDirectories: [] })).toBeUndefined();
    const shim = fakeGh(dir);
    expect(locateGhSync({ pathValue: dir, extraDirectories: [] })).toEqual({ path: shim, source: "path" });
  });
});

describe("the repository process runner", () => {
  /** The system's own programs and no `gh`. */
  const systemPath = process.platform === "win32" ? `${process.env.SystemRoot}\\System32` : "/usr/bin:/bin";

  it("runs the gh the locator finds, the downloaded copy included", async () => {
    const appSupport = path.join(root, "support");
    runnablePickyGh(appSupport);
    const runner = new ProcessRunner({ appSupportDir: appSupport, extraPathDirectories: [], baseEnv: () => ({ PATH: systemPath }) });
    const result = await runner.run({ lane: "summary", command: "gh", cwd: root, args: ["pr", "list"], timeoutMs: 5_000 });
    expect(Buffer.from(result.stdout).toString()).toBe("picky-gh pr list\n");
  });

  it("still prefers a gh on the PATH over the downloaded one", async () => {
    const appSupport = path.join(root, "support");
    await pickyGh(ghBinaryPath(appSupport, "2.103.3"));
    const mine = fakeGh(path.join(root, "mine"), 'console.log("mine");');
    const runner = new ProcessRunner({ appSupportDir: appSupport, extraPathDirectories: [], baseEnv: () => ({ PATH: joinPathList([path.dirname(mine), systemPath]) }) });
    const result = await runner.run({ lane: "summary", command: "gh", cwd: root, args: [], timeoutMs: 5_000 });
    expect(Buffer.from(result.stdout).toString()).toBe("mine\n");
  });

  it("runs Picky's copy when the gh on the PATH is too old, as the card does", async () => {
    const appSupport = path.join(root, "support");
    runnablePickyGh(appSupport);
    const old = fakeGh(path.join(root, "old"), 'console.log(process.argv[2] === "--version" ? "gh version 2.45.0 (2024-01-01)" : "old");');
    const runner = new ProcessRunner({ appSupportDir: appSupport, extraPathDirectories: [], baseEnv: () => ({ PATH: joinPathList([path.dirname(old), systemPath]) }) });
    const result = await runner.run({ lane: "summary", command: "gh", cwd: root, args: ["pr", "list"], timeoutMs: 5_000 });
    expect(Buffer.from(result.stdout).toString()).toBe("picky-gh pr list\n");
  });

  it("reports a missing gh as a start failure when nothing is installed anywhere", async () => {
    const runner = new ProcessRunner({ appSupportDir: path.join(root, "empty"), extraPathDirectories: [], baseEnv: () => ({ PATH: systemPath }) });
    const result = await runner.run({ lane: "summary", command: "gh", cwd: root, args: [], timeoutMs: 5_000 });
    expect(result.spawnError).toContain("ENOENT");
  });
});
