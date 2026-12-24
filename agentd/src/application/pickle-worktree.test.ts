import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPickleWorktree, createRandomlyNamedPickleWorktree, findPickleWorktree, pickleWorktreeSlug, PickleWorktreeError, randomPickleWorktreeName, removePickleWorktree } from "./pickle-worktree.js";

// Each test makes several repositories, and git is slow to start on Windows.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", "-c", "core.longpaths=true", ...args], { encoding: "utf8" }).trim();

let root: string;
let origin: string;
let repo: string;
let worktreesRoot: string;

function commit(cwd: string, file: string): string {
  writeFileSync(path.join(cwd, file), file);
  git(cwd, "add", file);
  git(cwd, "commit", "-qm", file);
  return git(cwd, "rev-parse", "HEAD");
}

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "pickle-worktree-")));
  origin = path.join(root, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q");
  commit(origin, "a.txt");
  repo = path.join(root, "product");
  execFileSync("git", ["clone", "-q", origin, repo]);
  worktreesRoot = path.join(root, "worktrees");
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("createPickleWorktree", () => {
  it("files the worktree under the repository name and the last branch segment, from origin's fresh default branch", async () => {
    const latest = commit(origin, "b.txt");

    const worktree = await createPickleWorktree({ repo, branch: "fix/long-token-hardening" }, { worktreesRoot });

    expect(worktree.path).toBe(path.join(worktreesRoot, "product", "long-token-hardening"));
    expect(worktree.branch).toBe("fix/long-token-hardening");
    expect(worktree.baseRef).toBe("origin/main");
    expect(git(worktree.path, "rev-parse", "HEAD")).toBe(latest);
    expect(git(worktree.path, "branch", "--show-current")).toBe("fix/long-token-hardening");
  });

  it("names the branch after the title and files a worktree of a worktree under the main repository", async () => {
    const first = await createPickleWorktree({ repo, title: "Sentry 에러 정리 (Login)" }, { worktreesRoot });
    expect(first.branch).toBe("sentry-login");

    const second = await createPickleWorktree({ repo: first.path, title: "다음 작업" }, { worktreesRoot, now: () => new Date(2026, 9, 30, 10, 15, 30) });
    expect(second.branch).toBe("pickle-20261030-101530");
    expect(second.path).toBe(path.join(worktreesRoot, "product", "pickle-20261030-101530"));
  });

  it("uses an explicit base as given, and falls back to the local ref when there is no remote", async () => {
    const local = commit(repo, "local.txt");
    const fromLocal = await createPickleWorktree({ repo, branch: "from-local", base: "main" }, { worktreesRoot });
    expect(git(fromLocal.path, "rev-parse", "HEAD")).toBe(local);

    git(repo, "remote", "remove", "origin");
    const offline = await createPickleWorktree({ repo, branch: "offline" }, { worktreesRoot });
    expect(offline.baseRef).toBe("HEAD");
    expect(git(offline.path, "rev-parse", "HEAD")).toBe(local);
  });

  it("warns when origin has no known default branch and HEAD is used instead", async () => {
    git(repo, "remote", "set-head", "origin", "-d");
    const worktree = await createPickleWorktree({ repo, branch: "no-default" }, { worktreesRoot });
    expect(worktree.baseRef).toBe("HEAD");
    expect(worktree.warnings.join(" ")).toContain("default branch is unknown");
  });

  it("refuses an existing branch, an existing folder, a missing base, and a folder that is not a repository", async () => {
    git(repo, "branch", "taken");
    await expect(createPickleWorktree({ repo, branch: "taken" }, { worktreesRoot })).rejects.toMatchObject({ code: "branch_exists" });

    mkdirSync(path.join(worktreesRoot, "product", "busy"), { recursive: true });
    await expect(createPickleWorktree({ repo, branch: "feat/busy" }, { worktreesRoot })).rejects.toMatchObject({ code: "path_exists" });
    await expect(createPickleWorktree({ repo, branch: "x", base: "no-such-ref" }, { worktreesRoot })).rejects.toMatchObject({ code: "base_not_found" });
    await expect(createPickleWorktree({ repo: root, branch: "x" }, { worktreesRoot })).rejects.toBeInstanceOf(PickleWorktreeError);
    expect(existsSync(path.join(worktreesRoot, "product", "x"))).toBe(false);
  });

  it("checks out paths longer than Windows' 260 characters, and removes them again", async () => {
    const deep = path.join(...Array.from({ length: 4 }, (_, index) => `${index}-${"long".repeat(17)}`));
    mkdirSync(path.join(origin, deep), { recursive: true });
    commit(origin, path.join(deep, "deep.txt"));

    const worktree = await createPickleWorktree({ repo, branch: "deep" }, { worktreesRoot });
    expect(existsSync(path.join(worktree.path, deep, "deep.txt"))).toBe(true);
    await removePickleWorktree(worktree);
    expect(existsSync(worktree.path)).toBe(false);
  });

  it("rollback waits for a program that still runs in the folder, which Windows does not remove meanwhile", async () => {
    const worktree = await createPickleWorktree({ repo, branch: "held" }, { worktreesRoot });
    const holder = spawn(process.execPath, ["-e", "console.log('up'); setTimeout(() => {}, 3000)"], { cwd: worktree.path, stdio: ["ignore", "pipe", "ignore"] });
    const ended = once(holder, "exit");
    await once(holder.stdout, "data");

    await removePickleWorktree(worktree);

    expect(existsSync(worktree.path)).toBe(false);
    expect(git(repo, "worktree", "list")).not.toContain("held");
    expect(git(repo, "branch", "--list", "held")).toBe("");
    await ended;
  });

  it("rollback removes the folder and the branch, so the same request works again", async () => {
    const worktree = await createPickleWorktree({ repo, branch: "retry-me" }, { worktreesRoot });
    writeFileSync(path.join(worktree.path, "scratch.txt"), "uncommitted");

    await removePickleWorktree(worktree);

    expect(existsSync(worktree.path)).toBe(false);
    expect(git(repo, "branch", "--list", "retry-me")).toBe("");
    await expect(createPickleWorktree({ repo, branch: "retry-me" }, { worktreesRoot })).resolves.toMatchObject({ path: worktree.path });
  });
});

describe("createRandomlyNamedPickleWorktree", () => {
  it("names the branch and the folder with the same random words, and draws again when the name is taken", async () => {
    const draws = [0, 0, 0, 0, 0.5, 0.5];
    const random = () => draws.shift() ?? 0.9;
    const taken = randomPickleWorktreeName(() => 0);
    git(repo, "branch", taken);

    const worktree = await createRandomlyNamedPickleWorktree(repo, { worktreesRoot, random });

    const expected = randomPickleWorktreeName(() => 0.5);
    expect(expected).not.toBe(taken);
    expect(worktree.branch).toBe(expected);
    expect(worktree.path).toBe(path.join(worktreesRoot, "product", expected));
    expect(git(worktree.path, "branch", "--show-current")).toBe(expected);
  });

  it("adds digits once every plain name it drew was taken, and says so when the folder is not a repository", async () => {
    const taken = randomPickleWorktreeName(() => 0);
    git(repo, "branch", taken);

    const worktree = await createRandomlyNamedPickleWorktree(repo, { worktreesRoot, random: () => 0 });
    expect(worktree.branch).toBe(`${taken}-1000`);

    await expect(createRandomlyNamedPickleWorktree(root, { worktreesRoot })).rejects.toMatchObject({ code: "not_a_repository" });
  });
});

describe("pickleWorktreeSlug", () => {
  it("keeps Latin words and digits only", () => {
    expect(pickleWorktreeSlug("Fix: Café login #42")).toBe("fix-cafe-login-42");
  });
});

describe("findPickleWorktree", () => {
  it("finds a kept worktree, and not one that is gone or on another branch", async () => {
    const made = await createPickleWorktree({ repo, branch: "fix/kept" }, { worktreesRoot });
    const found = await findPickleWorktree({ repoRoot: made.repoRoot, path: made.path, branch: made.branch });
    expect(found).toMatchObject({ repoRoot: made.repoRoot, path: made.path, branch: "fix/kept" });

    expect(await findPickleWorktree({ repoRoot: made.repoRoot, path: made.path, branch: "other" })).toBeUndefined();
    expect(await findPickleWorktree({ repoRoot: path.join(root, "elsewhere"), path: made.path, branch: made.branch })).toBeUndefined();
    await removePickleWorktree(made);
    expect(await findPickleWorktree({ repoRoot: made.repoRoot, path: made.path, branch: made.branch })).toBeUndefined();
  });
});

describe("a force-pushed base", () => {
  it("starts from the rewritten origin commit, not the stale remote-tracking ref", async () => {
    await createPickleWorktree({ repo, branch: "warmup" }, { worktreesRoot });
    git(origin, "commit", "--amend", "-qm", "rewritten");
    const rewritten = git(origin, "rev-parse", "HEAD");

    const worktree = await createPickleWorktree({ repo, branch: "after-force-push" }, { worktreesRoot });

    expect(git(worktree.path, "rev-parse", "HEAD")).toBe(rewritten);
    expect(worktree.warnings).toEqual([]);
  });
});
