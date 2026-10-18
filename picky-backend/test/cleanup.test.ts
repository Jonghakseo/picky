import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import { type FakeGoogle, installFakeGoogle } from "./support/fake-google.ts";
import { APP_ORIGIN, call, CookieJar, muteLogs, resetDatabase, rows } from "./support/harness.ts";
import { finishSignIn, signInWithGoogle, startSignIn } from "./support/login.ts";

let google: FakeGoogle;

beforeEach(async () => {
	muteLogs();
	vi.spyOn(console, "log").mockImplementation(() => {});
	await resetDatabase();
	google = await installFakeGoogle(env.GOOGLE_CLIENT_ID ?? "", env.GOOGLE_CLIENT_SECRET ?? "");
});

afterEach(() => {
	vi.restoreAllMocks();
});

const runDailyCleanup = () => worker.scheduled({ cron: "17 18 * * *", scheduledTime: Date.now() } as ScheduledController, env);
const past = () => new Date(Date.now() - 60_000).toISOString();

describe("daily cleanup", () => {
	it("deletes expired sessions and keeps signed-in devices working", async () => {
		const active = new CookieJar();
		await signInWithGoogle(active, google);
		await signInWithGoogle(new CookieJar(), google);
		const [stale] = await rows<{ id: string }>(`SELECT "id" FROM "session" ORDER BY "createdAt" DESC LIMIT 1`);
		await env.DB.prepare(`UPDATE "session" SET "expiresAt" = ? WHERE "id" = ?`).bind(past(), stale?.id).run();

		await runDailyCleanup();

		expect(await rows(`SELECT "id" FROM "session" WHERE "id" = ?`, stale?.id)).toEqual([]);
		expect(await rows(`SELECT "id" FROM "session"`)).toHaveLength(1);
		expect((await call("/api/me", { origin: APP_ORIGIN, cookie: active.header() })).status).toBe(200);
	});

	it("deletes the state of abandoned sign-ins but not one still in progress", async () => {
		const abandoned = new CookieJar();
		await startSignIn(abandoned);
		await env.DB.prepare(`UPDATE "verification" SET "expiresAt" = ?`).bind(past()).run();
		const inProgress = new CookieJar();
		const { authorizationUrl } = await startSignIn(inProgress);

		await runDailyCleanup();

		expect(await rows(`SELECT "id" FROM "verification"`)).toHaveLength(1);
		// The sign-in that was still open can finish after the cleanup.
		const callback = await finishSignIn(inProgress, google.approve(authorizationUrl));
		expect(callback.status).toBe(302);
		expect((await call("/api/me", { origin: APP_ORIGIN, cookie: inProgress.header() })).status).toBe(200);
	});

	it("drops rate-limit counters older than a day and keeps recent ones", async () => {
		const now = Date.now();
		await env.DB.batch([
			env.DB.prepare(`INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest") VALUES (?, ?, ?, ?)`)
				.bind("old", "203.0.113.1/sign-in/social", 3, now - 25 * 60 * 60 * 1000),
			env.DB.prepare(`INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest") VALUES (?, ?, ?, ?)`)
				.bind("recent", "203.0.113.2/sign-in/social", 3, now - 60_000),
		]);

		await runDailyCleanup();

		expect(await rows(`SELECT "id" FROM "rateLimit"`)).toEqual([{ id: "recent" }]);
	});
});
