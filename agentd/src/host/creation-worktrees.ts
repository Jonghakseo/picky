import { createRandomlyNamedPickleWorktree, removePickleWorktree, type PickleWorktree } from "../application/pickle-worktree.js";
import type { LogField } from "../local-log.js";
import { commandClass } from "./command-classes.js";
import { commandSessionId } from "./command-routing.js";

/** The error code of a creation whose new worktree could not be made; the message says why (not a repository, git failed). */
export const PICKLE_WORKTREE_FAILED_CODE = "pickleWorktreeFailed";

/** The git work behind a creation that asks for a new worktree. `main.ts` gives the plain-git one; tests give a fake. */
export interface CreationWorktreeGit {
  /** A new worktree of the repository at `repo`, on a new branch with a random name. */
  create(repo: string): Promise<PickleWorktree>;
  /** Removes a worktree `create` made and nothing has used yet, with its branch. */
  remove(worktree: PickleWorktree): Promise<void>;
}

type Frame = Record<string, unknown>;

/** What the relay does for a creation once its worktree exists, and how it answers one that cannot have a worktree. */
export interface CreationWorktreeRelay {
  stopped(): boolean;
  sendError(commandId: string | undefined, code: string, message: string): void;
  /** Places the command as if the client had sent it with the worktree as its folder. */
  proceed(frame: Frame, text: string): void;
}

/**
 * The worktrees one connection's creation commands asked for (`newWorktree` on `createEmptyPickleSession`, the dock's "start in a
 * new worktree"). The folder the command names is the repository; the Host makes a worktree of it on a new branch with a random
 * name before the Pickle's child starts, because the child starts in it, and the command goes on with the worktree as its folder.
 * The client keeps the repository as the folder it started the Pickle from. A worktree belongs to its Pickle once the child
 * acknowledged the creation; until then a creation that fails takes the worktree and its branch away again. A creation whose
 * answer never came (the connection closed after the command reached the child) keeps its worktree: the Pickle may exist.
 */
export class CreationWorktrees {
  private readonly pending = new Map<string, PickleWorktree>();

  constructor(
    private readonly git: CreationWorktreeGit | undefined,
    private readonly relay: CreationWorktreeRelay,
    private readonly log?: (event: string, fields?: Record<string, LogField>) => void,
  ) {}

  /** Takes a creation that asks for a new worktree: true when the command is handled here and placed later, or refused. */
  take(frame: Frame): boolean {
    if (frame.newWorktree !== true) return false;
    const commandId = typeof frame.id === "string" ? frame.id : undefined;
    const sessionId = commandSessionId(frame);
    const context = typeof frame.context === "object" && frame.context !== null ? (frame.context as Frame) : undefined;
    const repo = typeof context?.cwd === "string" && context.cwd.trim() !== "" ? context.cwd : undefined;
    const git = this.git;
    if (!git || frame.type !== "createEmptyPickleSession" || sessionId === undefined || repo === undefined) {
      this.relay.sendError(commandId, PICKLE_WORKTREE_FAILED_CODE, "A new worktree needs a named createEmptyPickleSession whose context names the repository folder.");
      return true;
    }
    void git.create(repo).then(
      (worktree) => {
        this.pending.set(sessionId, worktree);
        this.log?.("creation worktree made", { sessionId, path: worktree.path, branch: worktree.branch, baseRef: worktree.baseRef, ...(worktree.warnings.length > 0 ? { warnings: worktree.warnings.join(" | ") } : {}) });
        if (this.relay.stopped()) return this.discard(sessionId);
        // A daemon never sees the flag: it is given a folder like any other creation.
        const { newWorktree: _taken, ...rest } = frame;
        const next: Frame = { ...rest, context: { ...context, cwd: worktree.path } };
        this.relay.proceed(next, JSON.stringify(next));
      },
      (error: unknown) => this.relay.sendError(commandId, PICKLE_WORKTREE_FAILED_CODE, error instanceof Error ? error.message : String(error)),
    );
    return true;
  }

  /** The child answered the creation: the worktree is the Pickle's own, or goes away with a creation the child refused. */
  settle(sessionId: string, created: boolean): void {
    if (created) this.pending.delete(sessionId);
    else this.discard(sessionId);
  }

  /** A creation command that will not reach a daemon: the worktree made for it is removed. Does nothing for any other command. */
  discardFor(frame: Frame): void {
    const sessionId = commandClass(frame) === "creation" ? commandSessionId(frame) : undefined;
    if (sessionId !== undefined) this.discard(sessionId);
  }

  private discard(sessionId: string): void {
    const worktree = this.pending.get(sessionId);
    if (!worktree) return;
    this.pending.delete(sessionId);
    void this.git?.remove(worktree).then(
      () => this.log?.("creation worktree removed", { sessionId, path: worktree.path }),
      (error: unknown) => this.log?.("creation worktree removal failed", { sessionId, path: worktree.path, error: error instanceof Error ? error.message : String(error) }),
    );
  }
}

/** The dock waits on this creation, so a slow `git fetch` gives way to the local ref sooner than the CLI's does. */
const FETCH_TIMEOUT_MS = 5_000;

/** Plain git: the same worktree `picky pickle-create --worktree` makes, with a random name. */
export const plainGitCreationWorktrees: CreationWorktreeGit = {
  create: (repo) => createRandomlyNamedPickleWorktree(repo, { fetchTimeoutMs: FETCH_TIMEOUT_MS }),
  remove: (worktree) => removePickleWorktree(worktree),
};
