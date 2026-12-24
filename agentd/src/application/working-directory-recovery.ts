import { mkdirSync, rmdirSync, statSync } from "node:fs";
import { isAbsolute, resolve, sep, toNamespacedPath } from "node:path";
import { KeyedSerialQueue } from "../domain/keyed-serial-queue.js";
import { logAgentd } from "../local-log.js";
import { SessionInputUnavailableError } from "../domain/session-input-errors.js";
import { RuntimeWorkingDirectoryMissingError } from "../domain/working-directory.js";
import { fallbackProcessCwd } from "../process-cwd.js";
import { withPickyNotice, type BuiltPrompt } from "../prompt-builder.js";
import type { PickyAgentSession, PickyMessagePresentation } from "../protocol.js";
import type { RuntimeSessionHandle } from "../runtime/types.js";

/** The stored working folder when it is gone on disk. */
export function missingWorkingDirectory(session: Pick<PickyAgentSession, "cwd">): string | undefined {
  const cwd = session.cwd;
  if (!cwd) return undefined;
  try { return statSync(cwd).isDirectory() ? undefined : cwd; } catch { return cwd; }
}

export function workingDirectoryMissingError(cwd: string): SessionInputUnavailableError {
  return new SessionInputUnavailableError("workingDirectoryMissing", `Working folder does not exist: ${cwd}`);
}

/** A folder an explicit restore made, until the restore is known to have worked. */
export interface RestoreRecreation {
  /** The restore worked: records the system message and arms the agent's notice. */
  announce(): Promise<void>;
  /** The restore failed: removes what the recreation made while it is still empty, and puts the process back where it stood. */
  discard(): Promise<void>;
}

/** Removes `leaf` and the parents the recreation made (down to `first`), stopping at the first folder that is not empty. */
function removeEmptyFolders(leaf: string, first: string | undefined): void {
  if (first === undefined) return;
  // Windows names the first created folder in its `\\?\` form, so both are compared in that one. It is the path itself on POSIX.
  first = toNamespacedPath(first);
  let folder = toNamespacedPath(leaf);
  while (folder === first || folder.startsWith(first + sep)) {
    try { rmdirSync(folder); } catch { return; }
    if (folder === first) return;
    folder = resolve(folder, "..");
  }
}

interface Dependencies {
  session(sessionId: string): PickyAgentSession;
  isPickle(sessionId: string): boolean;
  appendLog(sessionId: string, line: string): Promise<void>;
  attachedHandle(sessionId: string): RuntimeSessionHandle | undefined;
  patch(sessionId: string, patch: Partial<PickyAgentSession>): Promise<void>;
  /** Attaches the session's runtime through its normal resume path. */
  attachRuntime(sessionId: string): Promise<RuntimeSessionHandle | undefined>;
  /** A child daemon moves its process into the folder the session continues in, before the runtime attaches. */
  folderReady?(cwd: string): void;
  recordSystemMessage(sessionId: string, text: string, presentation: PickyMessagePresentation): Promise<void>;
}

/**
 * A Pickle whose working folder was deleted (for example a merged git worktree) cannot resume:
 * Pi refuses to open a session in a missing folder. The user explicitly picks one of two ways
 * to continue; Picky never creates folders on its own, because resume also runs when the HUD
 * merely reads the session. A child daemon that resumes a session leaves its folder alone too
 * (`process-cwd.ts`); the one exception is an explicit restore that needs a fresh runtime
 * (`recreateForRestore`).
 */
export class WorkingDirectoryRecovery {
  private readonly agentNotices = new Map<string, string>();
  /** Folders the runtime refused to resume in, by session. */
  private readonly refusedFolders = new Map<string, string>();
  /** One recovery per session at a time, so a recreate and a move cannot interleave. */
  private readonly recoveries = new KeyedSerialQueue();

  constructor(private readonly deps: Dependencies) {}

  /** Remembers a resume the runtime refused because the folder is gone. Other failures are ignored. */
  noteResumeFailure(sessionId: string, error: unknown): void {
    if (!(error instanceof RuntimeWorkingDirectoryMissingError)) return;
    if (!this.refusedFolders.has(sessionId)) logAgentd("runtime resume refused: working folder missing", { sessionId, cwd: error.cwd });
    this.refusedFolders.set(sessionId, error.cwd);
  }

  /**
   * The folder the runtime refused, while it is still missing and still the session's folder.
   * Further resumes would fail the same way, so callers skip them and the composer offers recovery.
   */
  missingFolder(session: PickyAgentSession): string | undefined {
    const refused = this.refusedFolders.get(session.id);
    if (!refused) return undefined;
    // Pi reports the folder resolved (`path.resolve`); the stored one may carry a trailing slash.
    if (!session.cwd || resolve(refused) !== resolve(session.cwd) || !missingWorkingDirectory(session)) {
      this.refusedFolders.delete(session.id);
      return undefined;
    }
    return refused;
  }

  /** Rejects input to a Pickle whose runtime was refused for a missing folder, with its own code. */
  async rejectInput(sessionId: string, action: string): Promise<void> {
    const missing = this.missingFolder(this.deps.session(sessionId));
    if (!missing) return;
    await this.deps.appendLog(sessionId, `${action} rejected: working folder does not exist: ${missing}`);
    throw workingDirectoryMissingError(missing);
  }

  /**
   * `targetCwd` absent: recreate the stored folder empty. Present: continue in that existing folder.
   * Either way the runtime is attached before this returns, so the next message can go out.
   */
  async recover(sessionId: string, targetCwd?: string): Promise<void> {
    if (!this.deps.isPickle(sessionId)) throw new Error(`Session is not a Pickle: ${sessionId}`);
    await this.recoveries.run(sessionId, () => this.recoverNow(sessionId, targetCwd));
  }

  private async recoverNow(sessionId: string, targetCwd?: string): Promise<void> {
    const { previous, target, recreated } = this.prepareFolder(sessionId, targetCwd);
    const moved = target !== previous;
    if (moved) await this.deps.patch(sessionId, { cwd: target });
    this.refusedFolders.delete(sessionId);
    this.deps.folderReady?.(target);
    const handle = await this.deps.attachRuntime(sessionId);
    if (!handle) {
      // Keep the stored folder honest: a session that did not move stays where it was.
      if (moved) {
        await this.deps.patch(sessionId, { cwd: previous });
        // The folder was gone (moving is only for that), so a child that had entered the chosen one goes back where it stood.
        this.deps.folderReady?.(fallbackProcessCwd(previous));
      }
      throw new Error("Could not continue this Pickle in the chosen folder");
    }
    logAgentd("working folder recovered", { sessionId, mode: targetCwd === undefined ? "recreate" : "relocate", changed: recreated || moved ? 1 : 0 });
    if (recreated) {
      await this.announceRecreated(sessionId, previous);
    } else if (moved) {
      this.agentNotices.set(sessionId, `The previous working folder ${previous} no longer exists. Picky moved this session to ${target}. Files mentioned in earlier turns may not be in this folder; check before relying on them.`);
      await this.deps.recordSystemMessage(sessionId, `Working folder changed to ${target}.`, { code: "workingDirectoryMoved", params: { detail: target } });
    }
  }

  /**
   * An explicit restore of an archived Pickle whose runtime must start again (it carries a release approval): the runtime cannot
   * attach without its folder, so the folder is recreated empty exactly as the recovery's recreate does. Nothing is announced yet:
   * the caller announces once the fresh runtime passed its checks, or discards the folder when the restore fails after all, both
   * in the session's recovery queue so neither interleaves with a recovery the user started meanwhile.
   * Nothing when the runtime did not refuse the folder. Views, warm hints, and follow-ups never come here; they refuse or offer recovery instead.
   */
  async recreateForRestore(sessionId: string): Promise<RestoreRecreation | undefined> {
    return this.recoveries.run(sessionId, async () => {
      // Only after the runtime refused the resume for this folder: nothing else says the folder is what stops the restore.
      const previous = this.deps.isPickle(sessionId) ? this.missingFolder(this.deps.session(sessionId)) : undefined;
      if (!previous) return undefined;
      const firstCreated = mkdirSync(previous, { recursive: true });
      this.refusedFolders.delete(sessionId);
      this.deps.folderReady?.(previous);
      return {
        announce: () => this.recoveries.run(sessionId, async () => {
          logAgentd("working folder recovered", { sessionId, mode: "restore", changed: 1 });
          await this.announceRecreated(sessionId, previous);
        }),
        discard: () => this.recoveries.run(sessionId, async () => {
          this.deps.folderReady?.(fallbackProcessCwd(previous));
          this.refusedFolders.set(sessionId, previous);
          removeEmptyFolders(previous, firstCreated);
        }),
      };
    });
  }

  private async announceRecreated(sessionId: string, previous: string): Promise<void> {
    this.agentNotices.set(sessionId, `The working folder ${previous} had been deleted. Picky recreated it as an empty folder so this session can continue. Files and git state from earlier turns are not in it; do not assume they exist.`);
    await this.deps.recordSystemMessage(sessionId, `Picky created an empty working folder at ${previous}. Files from before are not in it.`, { code: "workingDirectoryRecreated", params: { detail: previous } });
  }

  /** Validates the request and, for a recreate, makes the empty folder. Nothing is stored yet. */
  private prepareFolder(sessionId: string, targetCwd: string | undefined): { previous: string; target: string; recreated: boolean } {
    const session = this.deps.session(sessionId);
    if (session.archived === true) throw new Error("Restore the Pickle before choosing its working folder");
    const previous = session.cwd;
    if (!previous) throw new Error("This Pickle has no working folder to recover");
    const target = targetCwd ?? previous;
    if (!isAbsolute(target)) throw new Error(`Working folder must be an absolute path: ${target}`);
    const folderMissing = missingWorkingDirectory(session) !== undefined;
    // Moving is only for a folder that is gone; it never swaps the folder of a working Pickle.
    if (target !== previous && (this.deps.attachedHandle(sessionId) || !folderMissing)) {
      throw new Error("The working folder is available again; this Pickle continues there");
    }
    if (targetCwd !== undefined) {
      if (missingWorkingDirectory({ cwd: target })) throw new Error(`Folder does not exist: ${target}`);
      return { previous, target, recreated: false };
    }
    if (folderMissing) mkdirSync(previous, { recursive: true });
    return { previous, target, recreated: folderMissing };
  }

  /**
   * Adds the pending folder notice to the next user message the model reads. Slash commands
   * are left alone: Pi parses them from the start of the text.
   */
  decorate(sessionId: string, text: string, kind: "followUp" | "steer", prompt: BuiltPrompt): BuiltPrompt {
    const notice = this.agentNotices.get(sessionId);
    if (!notice || text.trimStart().startsWith("/")) return prompt;
    this.agentNotices.delete(sessionId);
    return withPickyNotice(prompt, kind, notice);
  }

  forget(sessionId: string): void {
    this.agentNotices.delete(sessionId);
    this.refusedFolders.delete(sessionId);
  }
}
