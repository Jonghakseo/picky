import { env as baseEnv } from "cloudflare:workers";
import { vi } from "vitest";
import worker from "../../src/index.ts";
import type { BackendEnv } from "../../src/env.ts";

export const API = "http://localhost:8787";
export const APP_ORIGIN = "http://localhost:5173";
export const EVIL_ORIGIN = "https://evil.example";

export interface CallOptions {
	method?: string;
	origin?: string | null;
	cookie?: string;
	ip?: string | null;
	body?: unknown;
	headers?: Record<string, string>;
	env?: Partial<BackendEnv>;
	base?: string;
}

/** Sends one request through the real Worker handler with the test bindings. */
export async function call(path: string, options: CallOptions = {}): Promise<Response> {
	const method = options.method ?? "GET";
	const headers = new Headers(options.headers);
	if (options.origin) headers.set("origin", options.origin);
	if (options.cookie) headers.set("cookie", options.cookie);
	const ip = options.ip === undefined ? "203.0.113.10" : options.ip;
	if (ip !== null) headers.set("cf-connecting-ip", ip);
	let body: string | undefined;
	if (options.body !== undefined) {
		headers.set("content-type", "application/json");
		body = JSON.stringify(options.body);
	}
	const request = new Request(`${options.base ?? API}${path}`, { method, headers, body, redirect: "manual" });
	return worker.fetch(request, { ...baseEnv, ...options.env });
}

/** Wipes every table so tests start from an empty database. */
export async function resetDatabase(): Promise<void> {
	const db = baseEnv.DB;
	await db.batch(
		["rateLimit", "verification", "session", "account", "user"].map((table) =>
			db.prepare(`DELETE FROM "${table}"`),
		),
	);
}

export async function rows<T = Record<string, unknown>>(sql: string, ...values: unknown[]): Promise<T[]> {
	const result = await baseEnv.DB.prepare(sql).bind(...values).all<T>();
	return result.results;
}

/** Minimal cookie jar: remembers the latest value of each cookie a response sets. */
export class CookieJar {
	private readonly values = new Map<string, string>();

	absorb(response: Response): void {
		for (const line of response.headers.getSetCookie()) {
			const [pair = ""] = line.split(";");
			const separator = pair.indexOf("=");
			const name = pair.slice(0, separator).trim();
			const value = pair.slice(separator + 1).trim();
			if (value === "" || /;\s*max-age=0/i.test(line)) this.values.delete(name);
			else this.values.set(name, value);
		}
	}

	header(): string | undefined {
		if (this.values.size === 0) return undefined;
		return [...this.values].map(([name, value]) => `${name}=${value}`).join("; ");
	}

	names(): string[] {
		return [...this.values.keys()];
	}
}

export function setCookieLines(response: Response): string[] {
	return response.headers.getSetCookie();
}

export function sessionCookieLine(response: Response): string | undefined {
	return setCookieLines(response).find((line) => /session_token=/.test(line));
}

/** Silences expected Better Auth error logs so failing-path tests stay readable. */
export function muteLogs(): void {
	vi.spyOn(console, "error").mockImplementation(() => {});
}
