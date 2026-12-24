import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultPickyAppSupportDir } from "./platform/app-support-dir.js";
import type { AgentRuntime } from "./runtime/types.js";
import { cwdOrFallback, enterFolderAfterResume, fallbackProcessCwd, moveProcessCwd, stabilizeChildProcessCwd, stabilizeProcessCwd } from "./process-cwd.js";

describe("process cwd stabilization", () => {
  it("falls back when the current working directory cannot be read", () => {
    expect(cwdOrFallback("/stable", () => {
      throw Object.assign(new Error("uv_cwd"), { code: "ENOENT" });
    })).toBe("/stable");
  });

  it("switches the daemon cwd to a stable directory", () => {
    const mkdir = vi.fn();
    const chdir = vi.fn();

    const result = stabilizeProcessCwd("/stable", {
      mkdir: mkdir as never,
      chdir,
      cwd: () => "/stable",
    });

    expect(result).toEqual({ ok: true, cwd: "/stable" });
    expect(mkdir).toHaveBeenCalledWith("/stable", { recursive: true });
    expect(chdir).toHaveBeenCalledWith("/stable");
  });

  it("still reports a fallback cwd if stabilization fails after the launch cwd disappeared", () => {
    const error = Object.assign(new Error("permission denied"), { code: "EACCES" });
    const onError = vi.fn();

    const result = stabilizeProcessCwd("/stable", {
      mkdir: () => { throw error; },
      chdir: vi.fn(),
      cwd: () => { throw Object.assign(new Error("uv_cwd"), { code: "ENOENT" }); },
      onError,
    });

    expect(result.ok).toBe(false);
    expect(result.cwd).toBe("/stable");
    expect(result.error).toBe(error);
    expect(onError).toHaveBeenCalledWith(error);
  });
});

describe("the process folder of a child daemon", () => {
  /** A chdir that behaves like the real one for folders that are there or not, without moving the test process. */
  function fakeChdir(visited: string[]) {
    return (dir: string) => {
      visited.push(dir);
      if (!existsSync(dir)) throw Object.assign(new Error(`ENOENT: no such file or directory, chdir '${dir}'`), { code: "ENOENT" });
    };
  }

  it("makes the folder for a child that creates its Pickle, as before", () => {
    const root = mkdtempSync(join(tmpdir(), "picky-cwd-"));
    try {
      const target = join(root, "new", "folder");
      const visited: string[] = [];

      const result = stabilizeChildProcessCwd(target, { resume: false, chdir: fakeChdir(visited), cwd: () => target });

      expect(result).toEqual({ ok: true, cwd: target });
      expect(existsSync(target)).toBe(true);
      expect(visited).toEqual([target]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("never makes the folder for a child that resumes: it stands outside the home tree and says so", () => {
    const root = mkdtempSync(join(tmpdir(), "picky-cwd-"));
    try {
      const target = join(root, "deleted-worktree");
      const visited: string[] = [];
      // The support folder on Windows, in this test's own home; the real `chdir` makes it.
      mkdirSync(fallbackProcessCwd(target), { recursive: true });

      const result = stabilizeChildProcessCwd(target, { resume: true, chdir: fakeChdir(visited), cwd: () => visited.at(-1)! });

      expect(existsSync(target)).toBe(false);
      expect(existsSync(root)).toBe(true);
      expect(visited).toEqual([target, fallbackProcessCwd(target)]);
      expect(result).toEqual({ ok: true, cwd: fallbackProcessCwd(target), missing: true });
      expect(fallbackProcessCwd(target)).toBe(process.platform === "win32" ? process.env.PICKY_APP_SUPPORT_DIR ?? defaultPickyAppSupportDir() : "/");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("stands in the session's folder for a child that resumes when the folder is there", () => {
    const root = mkdtempSync(join(tmpdir(), "picky-cwd-"));
    try {
      const visited: string[] = [];

      const result = stabilizeChildProcessCwd(root, { resume: true, chdir: fakeChdir(visited), cwd: () => root });

      expect(result).toEqual({ ok: true, cwd: root });
      expect(visited).toEqual([root]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("still fails for a resuming child when the folder cannot be entered for another reason", () => {
    const denied = Object.assign(new Error("EACCES"), { code: "EACCES" });
    const onError = vi.fn();

    const result = stabilizeChildProcessCwd("/locked", { resume: true, chdir: () => { throw denied; }, cwd: () => "/", onError });

    expect(result).toMatchObject({ ok: false, error: denied });
    expect(onError).toHaveBeenCalledWith(denied);
  });

  it("moves into a recovered folder, and only reports a move that cannot happen", () => {
    const visited: string[] = [];
    expect(moveProcessCwd("/recovered", { chdir: (dir) => { visited.push(dir); } })).toBe(true);
    expect(visited).toEqual(["/recovered"]);

    const onError = vi.fn();
    expect(moveProcessCwd("/nowhere", { chdir: () => { throw new Error("ENOENT"); }, onError })).toBe(false);
    expect(onError).toHaveBeenCalledOnce();
  });

  it("enters the folder after the first resume that succeeds, not after a failed one, and only once", async () => {
    const outcomes = [new Error("refused"), "handle", "handle"];
    const runtime = { create: vi.fn(), resume: vi.fn(async () => { const next = outcomes.shift(); if (next instanceof Error) throw next; return next; }) } as unknown as AgentRuntime;
    const entered: string[] = [];
    enterFolderAfterResume(runtime, (cwd) => { entered.push(cwd); return true; });

    await expect(runtime.resume!("/pi.jsonl", { cwd: "/work/a" })).rejects.toThrow("refused");
    expect(entered).toEqual([]);
    await expect(runtime.resume!("/pi.jsonl", { cwd: "/work/a" })).resolves.toBe("handle");
    await runtime.resume!("/pi.jsonl", { cwd: "/work/b" });
    expect(entered).toEqual(["/work/a"]);
  });

  it("tries again at the next resume when the move into the folder failed", async () => {
    const runtime = { create: vi.fn(), resume: vi.fn(async () => "handle") } as unknown as AgentRuntime;
    const moves = [false, true];
    const attempted: string[] = [];
    enterFolderAfterResume(runtime, (cwd) => { attempted.push(cwd); return moves.shift() ?? true; });

    await runtime.resume!("/pi.jsonl", { cwd: "/work/a" });
    await runtime.resume!("/pi.jsonl", { cwd: "/work/a" });
    await runtime.resume!("/pi.jsonl", { cwd: "/work/a" });

    expect(attempted).toEqual(["/work/a", "/work/a"]);
  });
});
