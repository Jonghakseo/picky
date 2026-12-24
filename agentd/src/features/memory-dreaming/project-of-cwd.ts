import crypto from "node:crypto";
import { runGitCommand } from "../../platform/git-command.js";
import { nativeSpelling } from "../../platform/paths.js";

/**
 * The Memory Layer project id of a working folder, by the extension's own rules (`project-id.ts` in
 * `@ryan_nookpi/pi-extension-memory-layer`): the origin remote as a slug, else the root commit, else a hash of the
 * path. Cleanup uses it to pair a conversation with the project memories it may change.
 */
export async function memoryProjectIdOfCwd(cwd: string, git: (args: string[], cwd: string) => Promise<string | null> = runGit, platform: NodeJS.Platform = process.platform): Promise<string> {
  const remote = await git(["remote", "get-url", "origin"], cwd);
  if (remote) return normalizeRemoteUrl(remote);
  const root = (await git(["rev-list", "--max-parents=0", "HEAD"], cwd))?.split("\n")[0]?.trim();
  if (root) return `commit-${root.slice(0, 8)}`;
  // The extension hashes its working folder, which Windows normally spells the way `nativeSpelling` does; `c:/w` must not be another project.
  return `local-${crypto.createHash("sha256").update(nativeSpelling(cwd, platform)).digest("hex").slice(0, 8)}`;
}

/** The top folder of the git checkout holding `cwd`, or `cwd` itself outside git. Cleanup reads the documents under it. */
export async function repositoryRootOf(cwd: string, git: (args: string[], cwd: string) => Promise<string | null> = runGit): Promise<string> {
  const root = await git(["rev-parse", "--show-toplevel"], cwd);
  return root === null ? cwd : nativeSpelling(root);
}

/** `git@github.com:org/repo.git` and `https://github.com/org/repo` → `github-com-org-repo`. */
export function normalizeRemoteUrl(url: string): string {
  let normalized = url.trim();
  const ssh = /^[\w-]+@([\w.-]+):(.*)/.exec(normalized);
  if (ssh) normalized = `${ssh[1]}/${ssh[2]}`;
  return normalized
    .replace(/^https?:\/\//, "")
    .replace(/^ssh:\/\//, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "")
    .replace(/^[\w-]+@/, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
}

function runGit(args: string[], cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    runGitCommand(args, { cwd, timeoutMs: 5_000 }, (error, stdout) => {
      resolve(error ? null : stdout.trim() || null);
    });
  });
}
