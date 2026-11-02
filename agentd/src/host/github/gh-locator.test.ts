import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProcessRunner } from "../repository/process-runner.js";
import { locateGh, locateGhSync } from "./gh-locator.js";
import { ghBinaryPath, ghLinkDirectory } from "./gh-paths.js";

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

  it("reports the version `gh --version` printed, and none when it cannot be read", async () => {
    const onPath = await fakeGh(path.join(root, "bin", "gh"));
    const env = { PATH: path.dirname(onPath) };
    const found = await locateGh({ env, extraDirectories: [], readVersionOutput: async () => "gh version 2.99.0 (2026-10-01)\nhttps://github.com/cli/cli/releases/tag/v2.99.0\n" });
    expect(found).toEqual({ path: onPath, source: "path", version: "2.99.0" });
    const unknown = await locateGh({ env, extraDirectories: [], readVersionOutput: async () => { throw new Error("boom"); } });
    expect(unknown).toEqual({ path: onPath, source: "path" });
  });
});

describe("the repository process runner", () => {
  it("runs the gh the locator finds, the downloaded copy included", async () => {
    const appSupport = path.join(root, "support");
    await fakeGh(ghBinaryPath(appSupport, "2.103.3"), `#!/bin/sh\necho "picky-gh $*"\n`);
    const runner = new ProcessRunner({ appSupportDir: appSupport, extraPathDirectories: [], baseEnv: () => ({ PATH: "/usr/bin:/bin" }) });
    const result = await runner.run({ lane: "summary", command: "gh", cwd: root, args: ["pr", "list"], timeoutMs: 5_000 });
    expect(Buffer.from(result.stdout).toString()).toBe("picky-gh pr list\n");
  });

  it("still prefers a gh on the PATH over the downloaded one", async () => {
    const appSupport = path.join(root, "support");
    await fakeGh(ghBinaryPath(appSupport, "2.103.3"), `#!/bin/sh\necho picky\n`);
    const mine = await fakeGh(path.join(root, "mine", "gh"), `#!/bin/sh\necho mine\n`);
    const runner = new ProcessRunner({ appSupportDir: appSupport, extraPathDirectories: [], baseEnv: () => ({ PATH: `${path.dirname(mine)}:/usr/bin:/bin` }) });
    const result = await runner.run({ lane: "summary", command: "gh", cwd: root, args: [], timeoutMs: 5_000 });
    expect(Buffer.from(result.stdout).toString()).toBe("mine\n");
  });

  it("reports a missing gh as a start failure when nothing is installed anywhere", async () => {
    const runner = new ProcessRunner({ appSupportDir: path.join(root, "empty"), extraPathDirectories: [], baseEnv: () => ({ PATH: "/usr/bin:/bin" }) });
    const result = await runner.run({ lane: "summary", command: "gh", cwd: root, args: [], timeoutMs: 5_000 });
    expect(result.spawnError).toContain("ENOENT");
  });
});
