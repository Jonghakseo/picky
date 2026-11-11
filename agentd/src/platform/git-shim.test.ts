import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { exposeGitShim, gitShimDirectory, gitShimScript, withGitShimBeforeSystemBin } from "./git-shim.js";

const posixOnly = process.platform === "win32" ? describe.skip : describe;

describe("withGitShimBeforeSystemBin", () => {
  it("puts the shim directly before /usr/bin so a git the user installed earlier on PATH still wins", () => {
    expect(withGitShimBeforeSystemBin("/opt/homebrew/bin:/usr/bin:/bin", "/shims")).toBe("/opt/homebrew/bin:/shims:/usr/bin:/bin");
  });

  it("appends the shim when /usr/bin is not listed, and does not add it twice", () => {
    expect(withGitShimBeforeSystemBin("/opt/homebrew/bin", "/shims")).toBe("/opt/homebrew/bin:/shims");
    expect(withGitShimBeforeSystemBin("/shims:/usr/bin", "/shims")).toBe("/shims:/usr/bin");
  });
});

posixOnly("git shim script", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  function install(input: { toolsInstalled: boolean }): { shim: string; marker: string } {
    const folder = mkdtempSync(path.join(tmpdir(), "picky-git-shim-"));
    folders.push(folder);
    const marker = path.join(folder, "system-git-ran");
    const systemGit = path.join(folder, "system-git");
    writeFileSync(systemGit, `#!/bin/sh\necho "$@" > '${marker}'\necho real git\n`);
    chmodSync(systemGit, 0o755);
    const developerGit = path.join(folder, "developer-git");
    if (input.toolsInstalled) {
      writeFileSync(developerGit, "#!/bin/sh\n");
      chmodSync(developerGit, 0o755);
    }
    const shim = path.join(folder, "git");
    writeFileSync(shim, gitShimScript({ systemGit, candidates: [developerGit] }));
    chmodSync(shim, 0o755);
    return { shim, marker };
  }

  it("fails like a missing command and never starts the system git when developer tools are absent", () => {
    const { shim, marker } = install({ toolsInstalled: false });
    const result = spawnSync(shim, ["status"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    expect(result.status).toBe(127);
    expect(result.stderr).toContain("xcode-select --install");
    expect(spawnSync("/bin/test", ["-e", marker]).status).toBe(1);
  });

  it("hands every argument to the system git when developer tools are installed", () => {
    const { shim } = install({ toolsInstalled: true });
    const result = spawnSync(shim, ["-C", "/some folder", "status"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("real git");
  });
});

posixOnly("exposeGitShim", () => {
  it("writes an executable shim and lists its folder on PATH on macOS only", () => {
    const appSupportDir = mkdtempSync(path.join(tmpdir(), "picky-git-shim-home-"));
    try {
      const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin" };
      exposeGitShim(appSupportDir, env, "linux");
      expect(env.PATH).toBe("/usr/bin:/bin");

      exposeGitShim(appSupportDir, env, "darwin");
      expect(env.PATH).toBe(`${gitShimDirectory(appSupportDir)}:/usr/bin:/bin`);
      expect(spawnSync("/bin/test", ["-x", path.join(gitShimDirectory(appSupportDir), "git")]).status).toBe(0);
    } finally {
      rmSync(appSupportDir, { recursive: true, force: true });
    }
  });
});
