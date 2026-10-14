import { ARCHIVED_SESSION_RETENTION_DAYS, shouldPurgeArchivedSession } from "../domain/session-supervisor-projection-policy.js";
import { logAgentd } from "../local-log.js";
import type { PickyAgentSession } from "../protocol.js";

/**
 * Deletes every archived session whose retention period has passed. Each one goes through the
 * caller's explicit delete path, which stops attached work first. A session whose delete fails stays
 * (logged) so the next start tries it again, and one failure never blocks the others.
 */
export async function purgeStaleArchivedSessions(
  sessions: Iterable<PickyAgentSession>,
  deleteSession: (sessionId: string) => Promise<void>,
  now: number,
): Promise<void> {
  const removed: string[] = [];
  for (const session of [...sessions]) {
    if (!shouldPurgeArchivedSession(session, now)) continue;
    try {
      await deleteSession(session.id);
      removed.push(session.id);
    } catch (error) {
      logAgentd("archived session purge failed", {
        sessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (removed.length > 0) {
    logAgentd("archived sessions purged", {
      count: removed.length,
      retentionDays: ARCHIVED_SESSION_RETENTION_DAYS,
      sampleIds: removed.slice(0, 10).join(","),
    });
  }
}
