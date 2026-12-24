import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { OS_PID_FUNCTION } from "../host/__tests__/fake-command.js";
import { gitArguments, runGitCommand } from "./git-command.js";
import { isPidAlive } from "./process-control.js";

describe("runGitCommand", () => {
  it("allows long paths on Windows and changes nothing elsewhere", () => {
    expect(gitArguments(["-C", "C:\\repo", "status"], "win32")).toEqual(["-c", "core.longpaths=true", "-C", "C:\\repo", "status"]);
    expect(gitArguments(["status"], "darwin")).toEqual(["status"]);
  });

  it("gives what git printed, and its message when it failed", async () => {
    const run = (args: string[]) => new Promise<{ failed: boolean; stdout: string; stderr: string }>((resolve) => {
      runGitCommand(args, { timeoutMs: 20_000 }, (error, stdout, stderr) => resolve({ failed: error !== null, stdout, stderr }));
    });
    expect(await run(["--version"])).toMatchObject({ failed: false, stdout: expect.stringMatching(/^git version /) });
    expect(await run(["no-such-command"])).toMatchObject({ failed: true, stderr: expect.stringContaining("no-such-command") });
  }, 30_000);

  // On POSIX a timeout ends git alone, as it always did here.
  it.runIf(process.platform === "win32")("ends on Windows what git had started when its time is up", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "picky-git-command-"));
    try {
      const pidFile = path.join(dir, "pid");
      const script = path.join(dir, "hang.sh");
      writeFileSync(script, `${OS_PID_FUNCTION}sleep 60 &\nos_pid $! > "${pidFile.replaceAll("\\", "/")}"\nwait\n`);
      const failed = await new Promise<boolean>((resolve) => {
        runGitCommand(["-c", `alias.hang=!sh "${script.replaceAll("\\", "/")}"`, "hang"], { cwd: dir, timeoutMs: 5_000 }, (error) => resolve(error !== null));
      });
      expect(failed).toBe(true);
      expect(existsSync(pidFile)).toBe(true);
      const pid = Number(readFileSync(pidFile, "utf8"));
      await vi.waitFor(() => expect(isPidAlive(pid)).toBe(false), { timeout: 10_000 });
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 60_000);
});
