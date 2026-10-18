import type { BackendEnv } from "./env.ts";

export interface BackendConfig {
	/** Public origin of this API, without a trailing slash. */
	baseURL: string;
	/** True when the API is served over https. Cookies are then `Secure`. */
	secureCookies: boolean;
	/** Exact browser origins allowed to call the API with credentials. Includes `baseURL`. */
	allowedOrigins: readonly string[];
	authSecret: string;
	googleClientId: string;
	googleClientSecret: string;
}

export type ConfigResult =
	| { ok: true; config: BackendConfig }
	| { ok: false; problems: string[] };

const MIN_SECRET_LENGTH = 32;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Parses and validates the environment. Returns every problem found so one
 * deploy attempt surfaces all of them. Problem strings name the setting and
 * never include a secret's value.
 */
export function loadConfig(env: BackendEnv): ConfigResult {
	const problems: string[] = [];

	const baseURL = parseBaseURL(env.BETTER_AUTH_URL, problems);
	const secureCookies = baseURL?.startsWith("https://") ?? true;
	const extraOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS, secureCookies, problems);

	const authSecret = env.BETTER_AUTH_SECRET?.trim() ?? "";
	if (authSecret.length < MIN_SECRET_LENGTH) {
		problems.push(`BETTER_AUTH_SECRET must be set to at least ${MIN_SECRET_LENGTH} characters`);
	}
	const googleClientId = env.GOOGLE_CLIENT_ID?.trim() ?? "";
	if (!googleClientId) problems.push("GOOGLE_CLIENT_ID must be set");
	const googleClientSecret = env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
	if (!googleClientSecret) problems.push("GOOGLE_CLIENT_SECRET must be set");

	if (problems.length > 0 || baseURL === undefined) return { ok: false, problems };

	return {
		ok: true,
		config: {
			baseURL,
			secureCookies,
			allowedOrigins: [...new Set([baseURL, ...extraOrigins])],
			authSecret,
			googleClientId,
			googleClientSecret,
		},
	};
}

function parseBaseURL(value: string | undefined, problems: string[]): string | undefined {
	const origin = parseOrigin(value?.trim());
	if (origin === undefined) {
		problems.push("BETTER_AUTH_URL must be an origin such as https://api.picky.day (no path)");
		return undefined;
	}
	const url = new URL(origin);
	if (url.protocol === "http:" && !LOOPBACK_HOSTS.has(url.hostname)) {
		problems.push("BETTER_AUTH_URL may use http only for localhost");
		return undefined;
	}
	return origin;
}

function parseAllowedOrigins(
	value: string | undefined,
	secureCookies: boolean,
	problems: string[],
): string[] {
	const accepted: string[] = [];
	for (const raw of (value ?? "").split(",")) {
		const entry = raw.trim();
		if (!entry) continue;
		const origin = parseOrigin(entry);
		if (origin === undefined) {
			problems.push(`ALLOWED_ORIGINS entry "${entry}" must be an exact origin (no wildcard, path, or query)`);
			continue;
		}
		const url = new URL(origin);
		const loopbackHttp = url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
		if (url.protocol === "http:" && (secureCookies || !loopbackHttp)) {
			problems.push(`ALLOWED_ORIGINS entry "${entry}" must use https (http is limited to localhost in local development)`);
			continue;
		}
		accepted.push(origin);
	}
	return accepted;
}

/** Returns the origin only when `value` is already a canonical http(s) origin. */
function parseOrigin(value: string | undefined): string | undefined {
	if (!value) return undefined;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return undefined;
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
	// The URL parser tolerates characters such as `*` in a host. Origins here are literal.
	if (!/^([a-z0-9-]+(\.[a-z0-9-]+)*|\[[0-9a-f:]+\])$/.test(url.hostname)) return undefined;
	return url.origin === value ? value : undefined;
}
