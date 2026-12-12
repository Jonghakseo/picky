/**
 * Which New Pickle folders are the top of a git checkout, so the phone's sheet offers "Start in a New Worktree" where the Mac's
 * picker does (`PickyRecentPickleFolderPolicy.repositoryCwds`): a `.git` folder, or the `.git` file of a worktree, right in the
 * folder. A folder deeper inside a repository is left out, because the Pickle would start at the top of the new worktree. Only a
 * file check, like the app's: the Host runs git and refuses what is not a repository.
 *
 * The disk is asked as little as the Mac asks it (the Mac checks when its picker opens):
 * - The room list is rebuilt after every projection frame and never waits: `isRepository` answers from what is known (an unknown
 *   folder is not a repository yet) and `onChange` asks for a rebuild when an answer changes.
 * - A check starts only while a phone or browser is connected and on screen (`active`). With nobody looking, a sleeping external
 *   disk is not woken and no folder is touched without a user.
 * - One check at a time across all folders, from one queue without repeats: a folder on an unresponsive network share can hold
 *   a file call for tens of seconds, and several at once would take every thread of Node's file pool from the rest of the
 *   gateway (audit log, device store, uploads, the web bundle).
 * - An answer is checked again once it is `ANSWER_TTL_MS` old.
 */
import { access } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const ANSWER_TTL_MS = 30_000;
/** The lists hold a few dozen folders; answers for folders that left them are not worth keeping past this. */
const MAX_ANSWERS = 500;

export interface RepositoryFoldersOptions {
  /** An answer changed: the room list should be built again. */
  onChange: () => void;
  /** Whether a check may start now: a connected phone or browser is on screen. */
  active: () => boolean;
  hasGitEntry?: (path: string) => Promise<boolean>;
  now?: () => number;
}

export class RepositoryFolders {
  private readonly answers = new Map<string, { repository: boolean; checkedAtMs: number }>();
  /** Folders waiting for their check, oldest first, each once. */
  private readonly queue = new Set<string>();
  private running = false;
  private stopped = false;

  constructor(private readonly options: RepositoryFoldersOptions) {}

  isRepository(cwd: string): boolean {
    if (!isAbsolute(cwd)) return false;
    const held = this.answers.get(cwd);
    const now = this.options.now ?? Date.now;
    if ((!held || now() - held.checkedAtMs >= ANSWER_TTL_MS) && !this.stopped && this.options.active()) {
      this.queue.add(cwd);
      void this.pump();
    }
    return held?.repository ?? false;
  }

  /** The gateway is stopping: nothing waiting is checked, and a check under way changes nothing when it ends. */
  stop(): void {
    this.stopped = true;
    this.queue.clear();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let cwd = this.next(); cwd !== undefined; cwd = this.next()) {
        const hasGitEntry = this.options.hasGitEntry ?? ((path: string) => access(path).then(() => true, () => false));
        const repository = await hasGitEntry(join(cwd, ".git")).catch(() => false);
        if (this.stopped) return;
        this.record(cwd, repository);
      }
    } finally {
      this.running = false;
    }
  }

  private next(): string | undefined {
    if (this.stopped || !this.options.active()) {
      // Nobody is looking any more: what is left waits for the next rebuild that has someone to show it to.
      this.queue.clear();
      return undefined;
    }
    const [first] = this.queue;
    if (first !== undefined) this.queue.delete(first);
    return first;
  }

  private record(cwd: string, repository: boolean): void {
    const previous = this.answers.get(cwd)?.repository;
    if (this.answers.size >= MAX_ANSWERS && !this.answers.has(cwd)) this.answers.clear();
    this.answers.set(cwd, { repository, checkedAtMs: (this.options.now ?? Date.now)() });
    if (previous !== repository && (previous !== undefined || repository)) this.options.onChange();
  }
}
