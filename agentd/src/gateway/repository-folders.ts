/**
 * Which New Pickle folders are the top of a git checkout, so the phone's sheet offers "Start in a New Worktree" where the Mac's
 * picker does (`PickyRecentPickleFolderPolicy.repositoryCwds`): a `.git` folder, or the `.git` file of a worktree, right in the
 * folder. A folder deeper inside a repository is left out, because the Pickle would start at the top of the new worktree. Only a
 * file check, like the app's: the Host runs git and refuses what is not a repository.
 *
 * The room list is rebuilt after every projection frame, so an answer is kept for a while instead of asking the disk each time.
 */
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const ANSWER_TTL_MS = 30_000;

export class RepositoryFolders {
  private readonly answers = new Map<string, { repository: boolean; checkedAtMs: number }>();

  constructor(
    private readonly hasGitEntry: (path: string) => boolean = existsSync,
    private readonly now: () => number = Date.now,
  ) {}

  isRepository(cwd: string): boolean {
    if (!isAbsolute(cwd)) return false;
    const nowMs = this.now();
    const held = this.answers.get(cwd);
    if (held && nowMs - held.checkedAtMs < ANSWER_TTL_MS) return held.repository;
    const repository = this.hasGitEntry(join(cwd, ".git"));
    this.answers.set(cwd, { repository, checkedAtMs: nowMs });
    // The lists hold a few dozen folders; old answers for folders that left them are not worth keeping.
    if (this.answers.size > 500) this.answers.clear();
    return repository;
  }
}
