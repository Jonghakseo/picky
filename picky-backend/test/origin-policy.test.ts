import { beforeEach, describe, expect, it } from "vitest";
import { API, APP_ORIGIN, call, EVIL_ORIGIN, muteLogs, resetDatabase, rows } from "./support/harness.ts";

beforeEach(() => {
	muteLogs();
	return resetDatabase();
});

describe("CORS", () => {
	it("lets an allowed origin read responses with credentials", async () => {
		const response = await call("/api/me", { origin: APP_ORIGIN });
		expect(response.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN);
		expect(response.headers.get("access-control-allow-credentials")).toBe("true");
		expect(response.headers.get("vary")).toContain("Origin");
	});

	it("answers a preflight from an allowed origin with the methods and headers the client needs", async () => {
		const response = await call("/api/auth/sign-in/social", {
			method: "OPTIONS",
			origin: APP_ORIGIN,
			headers: { "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
		});
		expect(response.status).toBe(204);
		expect(response.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN);
		expect(response.headers.get("access-control-allow-credentials")).toBe("true");
		expect(response.headers.get("access-control-allow-methods")).toContain("POST");
		expect(response.headers.get("access-control-allow-headers")).toContain("content-type");
	});

	it("lets the API's own origin call itself", async () => {
		const response = await call("/api/me", { origin: API });
		expect(response.headers.get("access-control-allow-origin")).toBe(API);
	});

	it.each([
		["another site", EVIL_ORIGIN],
		["a sibling port on an allowed host", "http://localhost:5174"],
		["a look-alike of an allowed origin", "http://localhost:5173.evil.example"],
		["the opaque origin", "null"],
	])("refuses %s and grants it no CORS headers", async (_name, origin) => {
		for (const options of [{ method: "GET" }, { method: "OPTIONS" }, { method: "POST", body: {} }]) {
			const response = await call("/api/me", { ...options, origin });
			expect(response.status).toBe(403);
			expect(response.headers.get("access-control-allow-origin")).toBeNull();
			expect(response.headers.get("access-control-allow-credentials")).toBeNull();
		}
	});
});

describe("state-changing requests", () => {
	it("rejects a sign-in start from another origin before anything is stored", async () => {
		const response = await call("/api/auth/sign-in/social", {
			method: "POST",
			origin: EVIL_ORIGIN,
			body: { provider: "google", callbackURL: `${APP_ORIGIN}/done` },
		});
		expect(response.status).toBe(403);
		expect(response.headers.getSetCookie()).toEqual([]);
		expect(await rows(`SELECT id FROM "verification"`)).toEqual([]);
	});

	it("rejects a write with no Origin header even when a cookie is attached", async () => {
		const response = await call("/api/auth/sign-out", { method: "POST", cookie: "picky.session_token=anything" });
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "origin_required" });
	});

	it("does not let a cross-site page sign the user out", async () => {
		const response = await call("/api/auth/sign-out", { method: "POST", origin: EVIL_ORIGIN, cookie: "picky.session_token=anything" });
		expect(response.status).toBe(403);
	});
});
