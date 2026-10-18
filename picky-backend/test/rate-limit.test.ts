import { beforeEach, describe, expect, it } from "vitest";
import { APP_ORIGIN, call, muteLogs, resetDatabase, rows } from "./support/harness.ts";

beforeEach(() => {
	muteLogs();
	return resetDatabase();
});

const startSignIn = (ip: string | null) =>
	call("/api/auth/sign-in/social", {
		method: "POST",
		origin: APP_ORIGIN,
		ip,
		body: { provider: "google", callbackURL: `${APP_ORIGIN}/done` },
	});

describe("auth rate limiting", () => {
	it("stops one address from starting sign-in more than 10 times a minute, and counts in D1", async () => {
		for (let attempt = 1; attempt <= 10; attempt++) {
			expect((await startSignIn("198.51.100.7")).status, `attempt ${attempt}`).toBe(200);
		}
		const blocked = await startSignIn("198.51.100.7");
		expect(blocked.status).toBe(429);
		expect(blocked.headers.get("x-retry-after")).toMatch(/^\d+$/);
		expect(blocked.headers.get("access-control-allow-origin")).toBe(APP_ORIGIN);

		const counters = await rows<{ key: string; count: number }>(`SELECT key, count FROM "rateLimit"`);
		expect(counters.some((row) => row.key.includes("198.51.100.7") && row.count >= 10)).toBe(true);
	});

	it("keeps counting per address so one noisy client does not lock out another", async () => {
		for (let attempt = 0; attempt < 11; attempt++) await startSignIn("198.51.100.7");
		expect((await startSignIn("198.51.100.8")).status).toBe(200);
	});

	it("refuses auth requests that carry no client address instead of skipping the limit", async () => {
		const response = await startSignIn(null);
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "client_address_unavailable" });
		expect(await rows(`SELECT id FROM "verification"`)).toEqual([]);
	});
});
