import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProcessRunner } from "../repository/process-runner.js";
import { locateGh, locateGhSync } from "./gh-locator.js";
import { ghBinaryPath, ghLinkDirectory } from "./gh-paths.js";
import { runCommand } from "./gh-process.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-gh-locator-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function fakeGh(file: string, body = `#!/bin/sh\necho "gh $*"\n`): Promise<string> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, body, { mode: 0o755 });
  await chmod(file, 0o755);
  return file;
}

describe("the gh locator", () => {
  it("prefers the PATH, then the extra tool folders, then the copy Picky downloaded", async () => {
    const appSupport = path.join(root, "support");
    const onPath = await fakeGh(path.join(root, "shell-bin", "gh"));
    const extra = await fakeGh(path.join(root, "extra", "gh"));
    const picky = await fakeGh(ghBinaryPath(appSupport, "2.103.3"));
    const input = { pathValue: path.dirname(onPath), extraDirectories: [path.dirname(extra)], appSupportDir: appSupport };

    expect(locateGhSync(input)).toEqual({ path: onPath, source: "path" });
    expect(locateGhSync({ ...input, pathValue: "/nowhere" })).toEqual({ path: extra, source: "path" });
    expect(locateGhSync({ ...input, pathValue: "/nowhere", extraDirectories: [] })).toEqual({ path: picky, source: "picky" });
    expect(locateGhSync({ ...input, pathValue: "/nowhere", extraDirectories: [], appSupportDir: undefined })).toBeUndefined();
  });

  it("calls a Homebrew folder Homebrew, and takes the newest of several Picky copies", async () => {
    const appSupport = path.join(root, "support");
    await fakeGh(ghBinaryPath(appSupport, "2.99.0"));
    const newest = await fakeGh(ghBinaryPath(appSupport, "2.103.3"));
    expect(locateGhSync({ pathValue: undefined, extraDirectories: [], appSupportDir: appSupport })).toEqual({ path: newest, source: "picky" });

    const brew = await fakeGh(path.join(root, "opt", "homebrew", "Cellar", "gh", "2.99.0", "bin", "gh"));
    expect(locateGhSync({ pathValue: path.dirname(brew), extraDirectories: [] })?.source).toBe("homebrew");
  });

  it("finds Picky's copy through the stable link folder the runtimes put on their PATH", async () => {
    const appSupport = path.join(root, "support");
    const link = await fakeGh(path.join(ghLinkDirectory(appSupport), "gh"));
    expect(locateGhSync({ pathValue: path.dirname(link), extraDirectories: [], appSupportDir: appSupport })).toEqual({ path: link, source: "picky" });
  });

  it("passes over a user's gh too old to report its login status for Picky's copy, and keeps one whose version is new enough or unknown", async () => {
    const appSupport = path.join(root, "support");
    const versionGh = (version: string): string => `#!/bin/sh\necho "gh version ${version} (2024-01-01)"\n`;
    const old = await fakeGh(path.join(root, "old", "gh"), versionGh("2.45.0"));
    const current = await fakeGh(path.join(root, "current", "gh"), versionGh("2.81.0"));
    const unknown = await fakeGh(path.join(root, "unknown", "gh"), "#!/bin/sh\nexit 1\n");
    const picky = await fakeGh(ghBinaryPath(appSupport, "2.103.3"), versionGh("2.103.3"));
    const input = { pathValue: path.dirname(old), extraDirectories: [], appSupportDir: appSupport };

    expect(locateGhSync(input)).toEqual({ path: picky, source: "picky" });
    expect(locateGhSync({ ...input, appSupportDir: undefined })).toBeUndefined();
    expect(locateGhSync({ ...input, pathValue: `${path.dirname(old)}:${path.dirname(current)}` })).toEqual({ path: current, source: "path" });
    expect(locateGhSync({ ...input, pathValue: path.dirname(unknown) })).toEqual({ path: unknown, source: "path" });

    const readVersionOutput = async (ghPath: string): Promise<string | undefined> => {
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
    const onPath = await fakeGh(path.join(root, "bin", "gh"));
    const env = { PATH: path.dirname(onPath) };
    const found = await locateGh({ env, extraDirectories: [], readVersionOutput: async () => "gh version 2.99.0 (2026-10-01)\nhttps://github.com/cli/cli/releases/tag/v2.99.0\n" });
    expect(found).toEqual({ tool: { path: onPath, source: "path", version: "2.99.0" } });
    const unknown = await locateGh({ env, extraDirectories: [], readVersionOutput: async () => { throw new Error("boom"); } });
    expect(unknown).toEqual({ tool: { path: onPath, source: "path" } });
  });
});

describe("the repository process runner", () => {
  // Not /usr/bin: Linux distributions install gh there.
  const NO_GH_PATH = "/nowhere";

  it("runs the gh the locator finds, the downloaded copy included", async () => {
    const appSupport = path.join(root, "support");
    await fakeGh(ghBinaryPath(appSupport, "2.103.3"), `#!/bin/sh\necho "picky-gh $*"\n`);
    const runner = new ProcessRunner({ appSupportDir: appSupport, extraPathDirectories: [], baseEnv: () => ({ PATH: NO_GH_PATH }) });
    const result = await runner.run({ lane: "summary", command: "gh", cwd: root, args: ["pr", "list"], timeoutMs: 5_000 });
    expect(Buffer.from(result.stdout).toString()).toBe("picky-gh pr list\n");
  });

  it("still prefers a gh on the PATH over the downloaded one", async () => {
    const appSupport = path.join(root, "support");
    await fakeGh(ghBinaryPath(appSupport, "2.103.3"), `#!/bin/sh\necho picky\n`);
    const mine = await fakeGh(path.join(root, "mine", "gh"), `#!/bin/sh\necho mine\n`);
    const runner = new ProcessRunner({ appSupportDir: appSupport, extraPathDirectories: [], baseEnv: () => ({ PATH: path.dirname(mine) }) });
    const result = await runner.run({ lane: "summary", command: "gh", cwd: root, args: [], timeoutMs: 5_000 });
    expect(Buffer.from(result.stdout).toString()).toBe("mine\n");
  });

  it("runs Picky's copy when the gh on the PATH is too old, as the card does", async () => {
    const appSupport = path.join(root, "support");
    await fakeGh(ghBinaryPath(appSupport, "2.103.3"), `#!/bin/sh\necho "picky-gh $*"\n`);
    const old = await fakeGh(path.join(root, "old", "gh"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "gh version 2.45.0 (2024-01-01)"; else echo old; fi\n`);
    const runner = new ProcessRunner({ appSupportDir: appSupport, extraPathDirectories: [], baseEnv: () => ({ PATH: path.dirname(old) }) });
    const result = await runner.run({ lane: "summary", command: "gh", cwd: root, args: ["pr", "list"], timeoutMs: 5_000 });
    expect(Buffer.from(result.stdout).toString()).toBe("picky-gh pr list\n");
  });

  it("reports a missing gh as a start failure when nothing is installed anywhere", async () => {
    const runner = new ProcessRunner({ appSupportDir: path.join(root, "empty"), extraPathDirectories: [], baseEnv: () => ({ PATH: NO_GH_PATH }) });
    const result = await runner.run({ lane: "summary", command: "gh", cwd: root, args: [], timeoutMs: 5_000 });
    expect(result.spawnError).toContain("ENOENT");
  });
});
