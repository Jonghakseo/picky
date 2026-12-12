/**
 * Which New Pickle folders are the top of a git checkout, so the phone's sheet offers "Start in a New Worktree" where the Mac's
 * picker does (`PickyRecentPickleFolderPolicy.repositoryCwds`): a `.git` folder, or the `.git` file of a worktree, right in the
 * folder. A folder deeper inside a repository is left out, because the Pickle would start at the top of the new worktree. Only a
 * file check, like the app's: the Host runs git and refuses what is not a repository.
 *
 * The room list is rebuilt after every projection frame and must never wait on the disk: a folder on a network share or a
 * sleeping disk can hold a `stat` for tens of seconds, and the gateway's sockets would stall with it. So `isRepository` answers
 * from what is known (an unknown folder is not a repository yet), the check runs in the background, one at a time per folder,
 * and `onChange` asks for a rebuild when an answer changes. An answer is checked again once it is `ANSWER_TTL_MS` old.
 */
import { access } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const ANSWER_TTL_MS = 30_000;
/** The lists hold a few dozen folders; answers for folders that left them are not worth keeping past this. */
const MAX_ANSWERS = 500;

export class RepositoryFolders {
  private readonly answers = new Map<string, { repository: boolean; checkedAtMs: number }>();
  private readonly checking = new Set<string>();

  constructor(
    private readonly onChange: () => void,
    private readonly hasGitEntry: (path: string) => Promise<boolean> = (path) => access(path).then(() => true, () => false),
    private readonly now: () => number = Date.now,
  ) {}

  isRepository(cwd: string): boolean {
    if (!isAbsolute(cwd)) return false;
    const held = this.answers.get(cwd);
    if (!held || this.now() - held.checkedAtMs >= ANSWER_TTL_MS) this.check(cwd);
    return held?.repository ?? false;
  }

  private check(cwd: string): void {
    if (this.checking.has(cwd)) return;
    this.checking.add(cwd);
    void this.hasGitEntry(join(cwd, ".git")).then((repository) => {
      this.checking.delete(cwd);
      const previous = this.answers.get(cwd)?.repository;
      if (this.answers.size >= MAX_ANSWERS && !this.answers.has(cwd)) this.answers.clear();
      this.answers.set(cwd, { repository, checkedAtMs: this.now() });
      if (previous !== repository && (previous !== undefined || repository)) this.onChange();
    });
  }
}
