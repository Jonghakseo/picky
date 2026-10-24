/**
 * Temporary git repositories for the tests of the Host's repository worker (docs/multi-platform-plan.md step 3a-3). The service's
 * own answers are pinned by `contracts/repository/`; these tests need real repositories only to move real answers through the
 * worker, the relay, and a socket.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// A test run inside a git hook or a linked worktree must not reach the repository that runs it.
for (const key of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX"]) {
  delete process.env[key];
}

export interface TestRepository {
  /** The repository folder, resolved (`realpath`). */
  root: string;
  write(file: string, text: string): void;
  git(...args: string[]): string;
  commitAll(message: string): void;
  cleanUp(): void;
}

export function createRepository(): TestRepository {
  const parent = mkdtempSync(path.join(tmpdir(), "picky-repo-test-"));
  const root = path.join(realpathSync(parent), "work");
  mkdirSync(root);
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(parent, "empty-gitconfig"),
    GIT_AUTHOR_NAME: "Picky Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Picky Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  writeFileSync(path.join(parent, "empty-gitconfig"), "");
  const git = (...args: string[]): string => execFileSync("git", ["-C", root, ...args], { env, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", "/dev/null");
  return {
    root,
    write: (file, text) => {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    },
    git,
    commitAll: (message) => {
      git("add", "-A");
      git("commit", "-q", "-m", message);
    },
    cleanUp: () => rmSync(parent, { recursive: true, force: true }),
  };
}

/** Text of `lines` lines, each about 60 characters and different from the same line of another `variant`. */
export function bigText(lines: number, variant: string): string {
  return Array.from({ length: lines }, (_, index) => `line ${index} ${variant} ${"x".repeat(40)}`).join("\n") + "\n";
}

/**
 * Makes every git command in the repository start a program that records its pid in `<root>/../hook-pids` and then sleeps (the
 * `core.fsmonitor` hook runs for any command that reads the index), so a query hangs until something ends its processes.
 */
export function hangEveryGitCommand(repository: TestRepository): { pids(): number[] } {
  const pidFile = path.join(repository.root, "..", "hook-pids");
  const hook = path.join(repository.root, "..", "hook.sh");
  writeFileSync(hook, `#!/bin/sh\necho $$ >> '${pidFile}'\nexec sleep 120\n`, { mode: 0o755 });
  repository.git("config", "core.fsmonitor", hook);
  return {
    pids: () => (existsSync(pidFile) ? readFileSync(pidFile, "utf8").split("\n").filter(Boolean).map(Number) : []),
  };
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
