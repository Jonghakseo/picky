/**
 * Rate-limit counters older than this are dead: the longest window is a minute.
 * Keeping a day leaves room for clock skew without retaining IP-keyed rows.
 */
const RATE_LIMIT_RETENTION_MS = 24 * 60 * 60 * 1000;

export interface CleanupResult {
	sessions: number;
	verifications: number;
	rateLimits: number;
}

/**
 * Deletes rows that no longer serve sign-in: expired sessions (which still
 * hold an IP address and user-agent), expired OAuth state from abandoned
 * sign-ins, and stale rate-limit counters. Better Auth stores session and
 * verification expiry as ISO-8601 text and `rateLimit.lastRequest` as epoch
 * milliseconds, so both comparisons stay in their stored format.
 */
export async function deleteExpiredRows(db: D1Database, now: Date = new Date()): Promise<CleanupResult> {
	const [sessions, verifications, rateLimits] = await db.batch([
		db.prepare(`DELETE FROM "session" WHERE "expiresAt" < ?`).bind(now.toISOString()),
		db.prepare(`DELETE FROM "verification" WHERE "expiresAt" < ?`).bind(now.toISOString()),
		db.prepare(`DELETE FROM "rateLimit" WHERE "lastRequest" < ?`).bind(now.getTime() - RATE_LIMIT_RETENTION_MS),
	]);
	return {
		sessions: sessions?.meta.changes ?? 0,
		verifications: verifications?.meta.changes ?? 0,
		rateLimits: rateLimits?.meta.changes ?? 0,
	};
}
