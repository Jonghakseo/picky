import { logAgentd } from "../local-log.js";
import { hasPickleSessionMarkerLog, piSessionFilePathForSession, withPiSessionFileFromLogs } from "../domain/pi-session-files.js";
import { hasQuiescentReleasedAsyncOwner, recoverAsyncSession, recoverHeldChildSession, restoredSessionNeedsCommit, wasInterruptedMidTurn, shouldRestoreInterruptedRuntime, buildArchivedSessionRestartCancellation, buildOrphanedChildRecoverySession, buildUnattachedRuntimeBlock, shouldResumeIdleAsyncSession } from "../domain/session-supervisor-projection-policy.js";
import { shouldReattachBlockedSessionOnStartup } from "../domain/session-state-policy.js";
import { KeyedSerialQueue } from "../domain/keyed-serial-queue.js";
import type { PickyAgentSession } from "../protocol.js";
import type { RuntimeSessionHandle } from "../runtime/types.js";
import type { SessionMessageBuilder } from "../session-message-builder.js";
import { ORPHANED_CHILD_SESSION_RECOVERY_LOG, ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY, pendingFileWrites, type SessionStore } from "../session-store.js";

/** What a commit publishes to: nothing. A session being reloaded writes its file but ends in one snapshot. */
export const SILENT_PROJECTION_EMITTER = { emit: () => true };

export interface ChildSessionLeaseDependencies {
  store: Pick<SessionStore, "hasChildHome" | "loadChildSession" | "lendSession" | "takeBackSession" | "isLent" | "lentSessionIds" | "deleteSession">;
  /** Child daemons have no child sessions: they own their one session and run it. */
  isPrimary: boolean;
  /** The Host starts its primary with the list of live children; a primary started any other way is not leased from. */
  startedByHost: boolean;
  /** The sessions that have a child home. Owned by the supervisor, which reads it in its runtime guards. */
  childSessionIds: Set<string>;
  sessions: Map<string, PickyAgentSession>;
  pickleSessionIds: Set<string>;
  messages: Pick<SessionMessageBuilder, "hydrateSession" | "onSessionRemoved">;
  /** The first commit of a session loaded from its file (it has no earlier state to diff against). The completion it holds was announced by the run that finished it, so this commit announces nothing. */
  commit(session: PickyAgentSession): Promise<unknown>;
  commitBuilt(sessionId: string, build: (current: PickyAgentSession) => PickyAgentSession): Promise<unknown>;
  refreshTitle(sessionId: string): void;
  interruptedLiveState(sessionId: string): Promise<Partial<PickyAgentSession>>;
  resume(session: PickyAgentSession, options?: { afterDaemonRestart?: boolean }): Promise<RuntimeSessionHandle | undefined>;
  parkUnrestorable(persisted: PickyAgentSession, error: unknown): Promise<void>;
  /** Everything queued for the session's writes, finished (runtime events, queue updates, message journal operations). */
  settleQueuedWrites(sessionId: string): Promise<void>;
  /** Runs `work` in the session's write chain. */
  runSessionWrite(sessionId: string, work: () => Promise<void>): Promise<void>;
  /** Drops everything held in memory for a session whose files are gone. */
  forgetSession(sessionId: string): void;
  publishSnapshot(session: PickyAgentSession): void;
}

/**
 * A child session is one with a child home (`sessions/<id>/`). Its runtime only ever lives in a child daemon, so the primary
 * never attaches one; it remembers and reports the session, writes it in place while it holds the session's write lease,
 * stops writing it while the Host has lent the lease to the running child, and reloads it from its file when the Host gives
 * the lease back (docs/multi-platform-plan.md 6.5, step 2c-2b-2).
 *
 * It also owns the per-session load pipeline: startup runs it for every persisted session, and `giveBack` runs it for a
 * session that returns from its child (including one the primary never knew, which a child created after it started).
 */
export class ChildSessionLease {
  private readonly chains = new KeyedSerialQueue();
  /** Sessions being reloaded by `giveBack`: their commits write the file but publish nothing, the reload ends in one snapshot. */
  readonly reloading = new Set<string>();

  constructor(private readonly deps: ChildSessionLeaseDependencies) {}

  /**
   * Finishes the writes queued for the session, then refuses every further write for it (commit, save, metadata write,
   * stored write). The session stays in memory and keeps being reported. Answers once the last write is on disk, so the
   * child never races a write of this process.
   */
  async lend(sessionId: string): Promise<void> {
    this.requireHostStartedPrimary("lendSessionLease");
    await this.chains.run(sessionId, async () => {
      if (!this.deps.childSessionIds.has(sessionId) && !(await this.deps.store.hasChildHome(sessionId))) {
        throw new Error(`Pickle ${sessionId} is not a child session, so there is no write lease to lend`);
      }
      await this.deps.settleQueuedWrites(sessionId);
      // The marker rides the session's own write chain: writes queued before it finish, writes queued after it are refused.
      await this.deps.runSessionWrite(sessionId, async () => { this.deps.store.lendSession(sessionId); });
      await Promise.allSettled(pendingFileWrites());
      logAgentd("session write lease lent", { sessionId, known: this.deps.sessions.has(sessionId) ? 1 : 0 });
    });
  }

  /** The sessions whose lease is lent out right now. A restarted Host gives back the ones no child holds. */
  lentSessionIds(): string[] {
    this.requireHostStartedPrimary("listLentSessionLeases");
    return this.deps.store.lentSessionIds();
  }

  /**
   * The session's child process is gone. Takes the write lease back first, so no early return leaves a stale entry, then
   * reloads the session from its file (the child's last state), runs the load pipeline, and publishes one snapshot.
   * - A session that is not lent and that this process already holds has nothing to reload: a cheap success.
   * - A file that is gone (the child deleted the session, or never stored one) is forgotten, with any folder left without it.
   * - A file that cannot be read stays as startup leaves it: the folder and the quarantined copy are kept, the session is
   *   forgotten in memory, and the failure is logged. Only "gone" ever deletes anything.
   * Idempotent.
   */
  async giveBack(sessionId: string): Promise<void> {
    this.requireHostStartedPrimary("returnSessionLease");
    await this.chains.run(sessionId, async () => {
      const wasLent = this.deps.store.isLent(sessionId);
      this.deps.store.takeBackSession(sessionId);
      if (!this.deps.childSessionIds.has(sessionId) && !(await this.deps.store.hasChildHome(sessionId))) return; // not a child session: nothing was lent
      if (!wasLent && this.deps.sessions.has(sessionId)) return; // this process holds the session and never lent it: nothing changed behind its back
      const loaded = await this.deps.store.loadChildSession(sessionId);
      if (loaded.status === "missing") {
        await this.deps.store.deleteSession(sessionId);
        this.deps.forgetSession(sessionId);
        logAgentd("session lease returned for a deleted session", { sessionId });
        return;
      }
      if (loaded.status === "unreadable") {
        this.deps.forgetSession(sessionId);
        logAgentd("session lease returned for an unreadable session file; kept as it is", { sessionId });
        return;
      }
      const persisted = loaded.session;
      // The child's file is the truth: whatever this process held for the session is older.
      this.deps.sessions.delete(sessionId);
      this.deps.messages.onSessionRemoved(sessionId);
      this.deps.pickleSessionIds.delete(sessionId);
      this.reloading.add(sessionId);
      try {
        await this.restore(persisted);
      } finally {
        this.reloading.delete(sessionId);
      }
      const restored = this.deps.sessions.get(sessionId);
      if (restored) this.deps.publishSnapshot(restored);
      logAgentd("session write lease returned", { sessionId, status: restored?.status });
    });
  }

  private requireHostStartedPrimary(command: string): void {
    if (!this.deps.isPrimary) throw new Error(`${command} is for the primary daemon`);
    if (!this.deps.startedByHost) throw new Error(`${command} is accepted only by a primary the Host started`);
  }

  /**
   * A session with a child home is remembered and reported but never given a runtime here; one that was mid-run gets the
   * blocked state and guidance, written in place. A released archive gets no recovery (its evidence must stay intact).
   * Resolves to true when a runtime was resumed, so the caller reopens its idle admission in the turn it continues in.
   */
  async restore(persistedSession: PickyAgentSession): Promise<boolean> {
    const { deps } = this;
    const childSession = deps.isPrimary && await deps.store.hasChildHome(persistedSession.id);
    if (childSession) deps.childSessionIds.add(persistedSession.id);
    try {
      // The primary never runs a child session, so the owner's restart recovery would leave an idle one blocked for good.
      const withPiFile = withPiSessionFileFromLogs(persistedSession);
      const migratedSession = childSession ? recoverHeldChildSession(withPiFile) : recoverAsyncSession(withPiFile);
      const releasedOwner = hasQuiescentReleasedAsyncOwner(migratedSession);
      const isPickleSession = hasPickleSessionMarkerLog(migratedSession);
      if (isPickleSession) deps.pickleSessionIds.add(migratedSession.id);
      const session = isPickleSession
        ? { ...migratedSession, notifyMainOnCompletion: migratedSession.notifyMainOnCompletion ?? false, notifyMacOSOnCompletion: migratedSession.notifyMacOSOnCompletion ?? false }
        : migratedSession;
      if (restoredSessionNeedsCommit(session, persistedSession, releasedOwner)) await deps.commit(session);
      else deps.sessions.set(session.id, session);
      deps.messages.hydrateSession(session.id, session.messages);
      if (deps.pickleSessionIds.has(session.id)) deps.refreshTitle(session.id);

      if (session.logs.includes(ORPHANED_CHILD_SESSION_RECOVERY_LOG)) {
        // Strip the ORPHANED marker from the persisted logs after we surface the recovery summary once. Without this the
        // marker stays in logs forever and every subsequent restart re-enters this branch, leaving the dock icon
        // permanently in the blocked/help state even when the Pi session file is still alive and reattachable.
        await this.recover(session.id, (current, interrupted, now) => buildOrphanedChildRecoverySession(current, interrupted, now, ORPHANED_CHILD_SESSION_RECOVERY_LOG, ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY));
        return false;
      }
      if (shouldRestoreInterruptedRuntime(session, releasedOwner)) return await this.restoreInterruptedRuntime(session, childSession);
      if (!childSession && (shouldReattachBlockedSessionOnStartup(session, Boolean(piSessionFilePathForSession(session)))
        || shouldResumeIdleAsyncSession(session, releasedOwner, Boolean(piSessionFilePathForSession(session))))) {
        await deps.resume(session);
        return true;
      }
    } catch (error) {
      await deps.parkUnrestorable(persistedSession, error);
    }
    return false;
  }

  /** A session whose runtime was live when the daemon stopped. True when this daemon attached an owner again. */
  private async restoreInterruptedRuntime(session: PickyAgentSession, childSession: boolean): Promise<boolean> {
    if (session.archived === true) {
      await this.recover(session.id, buildArchivedSessionRestartCancellation);
      return false;
    }
    if (childSession) {
      // An idle child Pickle (waiting for input) stays as it is: the next follow-up starts its child.
      if (!wasInterruptedMidTurn(session)) return false;
      // Mid-run without the orphan marker (a session read some other way): the same guidance, and no runtime here.
      await this.recover(session.id, (current, interrupted, now) => buildOrphanedChildRecoverySession(current, interrupted, now, ORPHANED_CHILD_SESSION_RECOVERY_LOG, ORPHANED_CHILD_SESSION_RECOVERY_SUMMARY));
      return false;
    }
    const resumedHandle = await this.deps.resume(session, { afterDaemonRestart: true });
    if (!resumedHandle) {
      await this.recover(session.id, (current, interrupted, now) => buildUnattachedRuntimeBlock(current, interrupted, now, "Runtime not attached after daemon restart; start a new task or resume support is required"));
    }
    return true; // reopening idle admission is a no-op without an attached owner
  }

  private current(sessionId: string): PickyAgentSession {
    const session = this.deps.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown session: ${sessionId}`);
    return session;
  }

  private async recover(sessionId: string, build: (current: PickyAgentSession, interrupted: Partial<PickyAgentSession>, now: string) => PickyAgentSession): Promise<void> {
    const interrupted = await this.deps.interruptedLiveState(sessionId);
    const restored = build(this.current(sessionId), interrupted, new Date().toISOString());
    await this.deps.commitBuilt(sessionId, () => restored);
  }
}
