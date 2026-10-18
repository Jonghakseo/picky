import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendEnv } from "../src/env.ts";
import { APP_ORIGIN, call, muteLogs, resetDatabase } from "./support/harness.ts";

describe("health", () => {
	it("reports ok when the database answers and every setting is present", async () => {
		const response = await call("/health");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ status: "ok", auth: "configured", database: "ok" });
		expect(response.headers.get("cache-control")).toBe("no-store");
	});

	it("reports unavailable instead of ok while a secret is missing", async () => {
		muteLogs();
		const response = await call("/health", { env: { GOOGLE_CLIENT_SECRET: "" } });
		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({ status: "unavailable", auth: "not_configured" });
	});

	it("never echoes a secret in its output", async () => {
		const response = await call("/health");
		expect(await response.text()).not.toContain("test-only-secret");
	});

	it("rejects writes", async () => {
		const response = await call("/health", { method: "POST", origin: APP_ORIGIN });
		expect(response.status).toBe(405);
	});
});

describe("unknown routes", () => {
	it("answers 404 JSON outside /api and /health", async () => {
		const response = await call("/migrate", { method: "POST" });
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "not_found" });
	});

	it("keeps Better Auth endpoints that Picky does not need closed", async () => {
		const closed = [
			["POST", "/api/auth/sign-in/email"],
			["POST", "/api/auth/sign-up/email"],
			["GET", "/api/auth/list-sessions"],
			["POST", "/api/auth/update-user"],
			["POST", "/api/auth/get-access-token"],
			["GET", "/api/auth/list-accounts"],
			["POST", "/api/auth/link-social"],
			["POST", "/api/auth/callback/google"],
			["POST", "/api/auth/delete-user"],
			["GET", "/api/auth/delete-user/callback"],
		] as const;
		for (const [method, path] of closed) {
			const response = await call(path, { method, origin: APP_ORIGIN, body: method === "POST" ? {} : undefined });
			expect(response.status, `${method} ${path}`).toBe(404);
		}
	});
});

describe("fail closed without complete configuration", () => {
	beforeEach(() => {
		muteLogs();
		return resetDatabase();
	});

	const startLogin = (env: Partial<BackendEnv>) =>
		call("/api/auth/sign-in/social", {
			method: "POST",
			origin: APP_ORIGIN,
			body: { provider: "google", callbackURL: `${APP_ORIGIN}/done` },
			env,
		});

	it.each([
		["missing auth secret", { BETTER_AUTH_SECRET: undefined }],
		["short auth secret", { BETTER_AUTH_SECRET: "too-short" }],
		["missing Google client id", { GOOGLE_CLIENT_ID: "" }],
		["missing Google client secret", { GOOGLE_CLIENT_SECRET: undefined }],
		["missing public URL", { BETTER_AUTH_URL: undefined }],
		["public URL with a path", { BETTER_AUTH_URL: "https://api.picky.day/api" }],
		["plain http public URL on a real host", { BETTER_AUTH_URL: "http://api.picky.day" }],
		["wildcard allowed origin", { ALLOWED_ORIGINS: "https://*.example.com" }],
		["allowed origin with a path", { ALLOWED_ORIGINS: "http://localhost:5173/app" }],
		["plain http allowed origin on a real host", { ALLOWED_ORIGINS: "http://app.example.com" }],
	])("answers 503 for %s", async (_name, env) => {
		const response = await startLogin(env);
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "backend_not_configured" });
		expect(response.headers.getSetCookie()).toEqual([]);
	});

	it("also closes the current-user endpoint", async () => {
		const response = await call("/api/me", { env: { BETTER_AUTH_SECRET: undefined } });
		expect(response.status).toBe(503);
	});

	it("does not log secret values", async () => {
		const spy = vi.spyOn(console, "error");
		await startLogin({ BETTER_AUTH_SECRET: "short", GOOGLE_CLIENT_SECRET: "" });
		expect(JSON.stringify(spy.mock.calls)).not.toContain("short");
	});
});
