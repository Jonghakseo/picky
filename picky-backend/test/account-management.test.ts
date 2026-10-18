import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_DELETION_SIGN_IN_WINDOW_MS } from "../src/account.ts";
import { ALICE, type FakeGoogle, type GoogleProfile, installFakeGoogle } from "./support/fake-google.ts";
import { APP_ORIGIN, call, CookieJar, muteLogs, resetDatabase, rows } from "./support/harness.ts";
import { signInWithGoogle } from "./support/login.ts";

const BOB: GoogleProfile = {
	sub: "google-sub-bob",
	email: "bob@example.com",
	name: "Bob Lee",
	emailVerified: true,
};

interface ListedSession {
	id: string;
	current: boolean;
	createdAt: string;
	updatedAt: string;
	expiresAt: string;
	ipAddress: string | null;
	userAgent: string | null;
}

let google: FakeGoogle;

beforeEach(async () => {
	muteLogs();
	await resetDatabase();
	google = await installFakeGoogle(env.GOOGLE_CLIENT_ID ?? "", env.GOOGLE_CLIENT_SECRET ?? "");
});

afterEach(() => {
	vi.restoreAllMocks();
});

async function signedIn(profile: GoogleProfile = ALICE): Promise<CookieJar> {
	const jar = new CookieJar();
	await signInWithGoogle(jar, google, profile);
	return jar;
}

const me = (jar: CookieJar) => call("/api/me", { origin: APP_ORIGIN, cookie: jar.header() });

async function listSessions(jar: CookieJar): Promise<ListedSession[]> {
	const response = await call("/api/me/sessions", { origin: APP_ORIGIN, cookie: jar.header() });
	expect(response.status).toBe(200);
	return ((await response.json()) as { sessions: ListedSession[] }).sessions;
}

const revoke = (jar: CookieJar, id: string) =>
	call(`/api/me/sessions/${id}`, { method: "DELETE", origin: APP_ORIGIN, cookie: jar.header() });

describe("listing where the person is signed in", () => {
	it("shows only their own unexpired sessions, marks this device, and never returns a session token", async () => {
		const laptop = await signedIn();
		const phone = await signedIn();
		const expired = await signedIn();
		await signedIn(BOB);
		const [expiredSession] = (await listSessions(expired)).filter((session) => session.current);
		await env.DB.prepare(`UPDATE "session" SET "expiresAt" = ? WHERE "id" = ?`)
			.bind(new Date(Date.now() - 60_000).toISOString(), expiredSession?.id)
			.run();

		const response = await call("/api/me/sessions", { origin: APP_ORIGIN, cookie: laptop.header() });
		const body = await response.text();
		const { sessions } = JSON.parse(body) as { sessions: ListedSession[] };

		expect(sessions).toHaveLength(2);
		expect(sessions[0]?.current).toBe(true);
		expect(sessions.filter((session) => session.current)).toHaveLength(1);
		expect(sessions.map((session) => session.id)).not.toContain(expiredSession?.id);
		expect(Object.keys(sessions[0] ?? {}).sort()).toEqual(
			["createdAt", "current", "expiresAt", "id", "ipAddress", "updatedAt", "userAgent"],
		);
		expect(sessions[0]?.ipAddress).toBe("203.0.113.10");
		const tokens = await rows<{ token: string }>(`SELECT "token" FROM "session"`);
		for (const { token } of tokens) expect(body).not.toContain(token);
		expect((await listSessions(phone)).find((session) => session.current)?.id).not.toBe(sessions[0]?.id);
	});

	it("replaces this browser's previous session when it signs in again, and leaves other devices alone", async () => {
		const browser = new CookieJar();
		await signInWithGoogle(browser, google);
		const firstCookie = browser.header();
		const otherDevice = await signedIn();

		await signInWithGoogle(browser, google);

		const sessions = await listSessions(browser);
		expect(sessions).toHaveLength(2);
		expect(sessions.filter((session) => session.current)).toHaveLength(1);
		expect((await call("/api/me", { origin: APP_ORIGIN, cookie: firstCookie })).status).toBe(401);
		expect((await me(browser)).status).toBe(200);
		expect((await me(otherDevice)).status).toBe(200);
	});

	it("hands back a refreshed session cookie once the session is old enough to be extended", async () => {
		const laptop = await signedIn();
		expect((await me(laptop)).headers.getSetCookie()).toEqual([]);

		// Five days left of seven: past the one-day update age.
		await env.DB.prepare(`UPDATE "session" SET "expiresAt" = ?`)
			.bind(new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString())
			.run();

		const response = await me(laptop);
		expect(response.status).toBe(200);
		expect(response.headers.getSetCookie().some((line) => /session_token=/.test(line))).toBe(true);
		const { session } = (await response.json()) as { session: { expiresAt: string } };
		expect(new Date(session.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
	});

	it("requires a session", async () => {
		const response = await call("/api/me/sessions", { origin: APP_ORIGIN });
		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthenticated" });
	});
});

describe("signing devices out", () => {
	it("signs one other device out without touching this one", async () => {
		const laptop = await signedIn();
		const phone = await signedIn();
		const phoneSession = (await listSessions(phone)).find((session) => session.current);

		const response = await revoke(laptop, phoneSession?.id ?? "");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ revoked: 1, current: false });

		expect((await me(phone)).status).toBe(401);
		expect((await me(laptop)).status).toBe(200);
		expect(await rows(`SELECT "id" FROM "session" WHERE "id" = ?`, phoneSession?.id)).toEqual([]);
	});

	it("treats another person's session as unknown and leaves it signed in", async () => {
		const alice = await signedIn();
		const bob = await signedIn(BOB);
		const bobSession = (await listSessions(bob)).find((session) => session.current);

		const response = await revoke(alice, bobSession?.id ?? "");
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "session_not_found" });
		expect((await me(bob)).status).toBe(200);
	});

	it("signs this browser out, server side and in its cookies, when it revokes its own session", async () => {
		const laptop = await signedIn();
		const cookieBefore = laptop.header();
		const current = (await listSessions(laptop)).find((session) => session.current);

		const response = await revoke(laptop, current?.id ?? "");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ revoked: 1, current: true });
		laptop.absorb(response);

		expect(laptop.names().some((name) => name.endsWith("session_token"))).toBe(false);
		expect((await call("/api/me", { origin: APP_ORIGIN, cookie: cookieBefore })).status).toBe(401);
	});

	it("signs out every other device of the same person only", async () => {
		const laptop = await signedIn();
		const phone = await signedIn();
		const tablet = await signedIn();
		const bob = await signedIn(BOB);

		const response = await call("/api/me/sessions/revoke-others", {
			method: "POST",
			origin: APP_ORIGIN,
			cookie: laptop.header(),
			body: {},
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ revoked: 2 });

		expect((await me(phone)).status).toBe(401);
		expect((await me(tablet)).status).toBe(401);
		expect((await me(laptop)).status).toBe(200);
		expect((await me(bob)).status).toBe(200);
		expect(await listSessions(laptop)).toHaveLength(1);
	});

	it("refuses a revoke request that a browser would not send with an Origin", async () => {
		const laptop = await signedIn();
		const phone = await signedIn();
		const phoneSession = (await listSessions(phone)).find((session) => session.current);

		const response = await call(`/api/me/sessions/${phoneSession?.id}`, { method: "DELETE", origin: null, cookie: laptop.header() });
		expect(response.status).toBe(403);
		expect((await me(phone)).status).toBe(200);
	});
});

describe("deleting the account", () => {
	it("erases the person, their Google link, and every session after a recent sign-in", async () => {
		const laptop = await signedIn();
		const phone = await signedIn();
		const bob = await signedIn(BOB);
		const cookieBefore = laptop.header();

		const response = await call("/api/me", { method: "DELETE", origin: APP_ORIGIN, cookie: laptop.header() });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ deleted: true });
		laptop.absorb(response);

		expect(laptop.names().some((name) => name.endsWith("session_token"))).toBe(false);
		expect((await call("/api/me", { origin: APP_ORIGIN, cookie: cookieBefore })).status).toBe(401);
		expect((await me(phone)).status).toBe(401);
		expect(await rows(`SELECT "id" FROM "user" WHERE "email" = ?`, ALICE.email)).toEqual([]);
		expect(await rows(`SELECT "id" FROM "account" WHERE "accountId" = ?`, ALICE.sub)).toEqual([]);
		expect(await rows(`SELECT "id" FROM "session"`)).toHaveLength(1);
		expect((await me(bob)).status).toBe(200);

		// Signing in again starts a new, empty account.
		const again = await signedIn();
		const body = (await (await me(again)).json()) as { user: { email: string } };
		expect(body.user.email).toBe(ALICE.email);
		expect(await rows(`SELECT "id" FROM "user" WHERE "email" = ?`, ALICE.email)).toHaveLength(1);
	});

	it("lets D1 cascade a direct operator delete of the user to the Google link and every session", async () => {
		const laptop = await signedIn();
		await signedIn();
		const [user] = await rows<{ id: string }>(`SELECT "id" FROM "user" WHERE "email" = ?`, ALICE.email);
		expect(await rows(`SELECT "id" FROM "session" WHERE "userId" = ?`, user?.id)).toHaveLength(2);
		const cookieBefore = laptop.header();

		await env.DB.prepare(`DELETE FROM "user" WHERE id = ?`).bind(user?.id).run();

		expect(await rows(`SELECT "id" FROM "session" WHERE "userId" = ?`, user?.id)).toEqual([]);
		expect(await rows(`SELECT "id" FROM "account" WHERE "userId" = ?`, user?.id)).toEqual([]);
		expect((await call("/api/me", { origin: APP_ORIGIN, cookie: cookieBefore })).status).toBe(401);
	});

	it("asks for a fresh Google sign-in when this session is older than the deletion window", async () => {
		const laptop = await signedIn();
		const signedInAt = new Date(Date.now() - ACCOUNT_DELETION_SIGN_IN_WINDOW_MS - 60_000).toISOString();
		await env.DB.prepare(`UPDATE "session" SET "createdAt" = ?`).bind(signedInAt).run();

		const response = await call("/api/me", { method: "DELETE", origin: APP_ORIGIN, cookie: laptop.header() });
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "recent_sign_in_required" });
		expect(await rows(`SELECT "id" FROM "user"`)).toHaveLength(1);
		expect((await me(laptop)).status).toBe(200);
	});

	it("refuses deletion without a session or without a browser Origin", async () => {
		const laptop = await signedIn();
		expect((await call("/api/me", { method: "DELETE", origin: APP_ORIGIN })).status).toBe(401);
		expect((await call("/api/me", { method: "DELETE", origin: null, cookie: laptop.header() })).status).toBe(403);
		expect(await rows(`SELECT "id" FROM "user"`)).toHaveLength(1);
	});

	it("lets an allowed origin send the DELETE preflight", async () => {
		const response = await call("/api/me", {
			method: "OPTIONS",
			origin: APP_ORIGIN,
			headers: { "access-control-request-method": "DELETE" },
		});
		expect(response.status).toBe(204);
		expect(response.headers.get("access-control-allow-methods")).toContain("DELETE");
	});
});
