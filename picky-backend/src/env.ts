/**
 * Bindings and settings the Worker reads. Everything except `DB` is optional on
 * purpose: a missing value is a deploy problem that `loadConfig` reports and
 * the Worker answers with a fail-closed 503, never a silent default.
 */
export interface BackendEnv {
	/** D1 database that holds users, sessions, accounts, and rate-limit counters. */
	DB: D1Database;
	/** Public origin of this API, for example `https://api.picky.day`. A plain var. */
	BETTER_AUTH_URL?: string;
	/** Comma-separated browser origins that may call the API with credentials. A plain var. */
	ALLOWED_ORIGINS?: string;
	/** Secret. At least 32 characters of random data. */
	BETTER_AUTH_SECRET?: string;
	/** Secret. OAuth client ID of the Google "Web application" client. */
	GOOGLE_CLIENT_ID?: string;
	/** Secret. OAuth client secret of the same Google client. */
	GOOGLE_CLIENT_SECRET?: string;
}
