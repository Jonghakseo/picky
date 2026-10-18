import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALICE, type FakeGoogle, installFakeGoogle } from "./support/fake-google.ts";
import { API, APP_ORIGIN, call, CookieJar, muteLogs, resetDatabase, rows, sessionCookieLine } from "./support/harness.ts";
import { AFTER_LOGIN, finishSignIn, signInWithGoogle, startSignIn } from "./support/login.ts";

let google: FakeGoogle;

beforeEach(async () => {
	muteLogs();
	await resetDatabase();
	google = await installFakeGoogle(env.GOOGLE_CLIENT_ID ?? "", env.GOOGLE_CLIENT_SECRET ?? "");
});

afterEach(() => {
	vi.restoreAllMocks();
});

const me = (jar: CookieJar, origin: string | null = APP_ORIGIN) => call("/api/me", { origin, cookie: jar.header() });

describe("completing Google sign-in", () => {
	it("signs the person in, lands on the requested page, and exposes who they are", async () => {
		const jar = new CookieJar();
		const callback = await signInWithGoogle(jar, google);

		expect(callback.status).toBe(302);
		expect(callback.headers.get("location")).toBe(AFTER_LOGIN);

		const sessionCookie = sessionCookieLine(callback);
		expect(sessionCookie).toMatch(/HttpOnly/i);
		expect(sessionCookie).toMatch(/SameSite=Lax/i);
		expect(sessionCookie).toMatch(/Max-Age=604800/i);

		const response = await me(jar);
		expect(response.status).toBe(200);
		const body = (await response.json()) as { user: Record<string, unknown>; session: { expiresAt: string } };
		expect(body.user).toMatchObject({ name: ALICE.name, email: ALICE.email, image: ALICE.picture });
		expect(Object.keys(body.user).sort()).toEqual(["email", "id", "image", "name"]);
		expect(Date.parse(body.session.expiresAt)).toBeGreaterThan(Date.now());
	});

	it("proves the code exchange to Google with the client secret, callback, and PKCE verifier", async () => {
		await signInWithGoogle(new CookieJar(), google);
		expect(google.tokenRequests).toHaveLength(1);
		const exchange = google.tokenRequests[0];
		expect(exchange?.get("grant_type")).toBe("authorization_code");
		expect(exchange?.get("redirect_uri")).toBe(`${API}/api/auth/callback/google`);
		expect(exchange?.get("code_verifier")?.length).toBeGreaterThanOrEqual(43);
	});

	it("stores no Google token, not even when Google returns them", async () => {
		await signInWithGoogle(new CookieJar(), google);
		const accounts = await rows<Record<string, unknown>>(`SELECT * FROM "account"`);
		expect(accounts).toHaveLength(1);
		expect(accounts[0]).toMatchObject({
			providerId: "google",
			accountId: ALICE.sub,
			accessToken: null,
			refreshToken: null,
			idToken: null,
			accessTokenExpiresAt: null,
			refreshTokenExpiresAt: null,
			password: null,
		});
		const dump = JSON.stringify(await rows(`SELECT * FROM "user"`)) + JSON.stringify(accounts) + JSON.stringify(await rows(`SELECT * FROM "session"`));
		expect(dump).not.toContain("fake-google-");
	});

	it("keeps one user and still stores no token when the same person signs in again", async () => {
		await signInWithGoogle(new CookieJar(), google);
		await signInWithGoogle(new CookieJar(), google);
		expect(await rows(`SELECT id FROM "user"`)).toHaveLength(1);
		const accounts = await rows<Record<string, unknown>>(`SELECT accessToken, refreshToken, idToken FROM "account"`);
		expect(accounts).toEqual([{ accessToken: null, refreshToken: null, idToken: null }]);
		expect(await rows(`SELECT id FROM "session"`)).toHaveLength(2);
	});

	it("marks cookies Secure with the __Secure- prefix on an https deployment", async () => {
		const secureEnv = { BETTER_AUTH_URL: "https://api.picky.day", ALLOWED_ORIGINS: "https://app.example.com" };
		const base = "https://api.picky.day";
		const start = await call("/api/auth/sign-in/social", {
			method: "POST",
			origin: "https://app.example.com",
			env: secureEnv,
			base,
			body: { provider: "google", callbackURL: "https://app.example.com/done" },
		});
		const jar = new CookieJar();
		jar.absorb(start);
		const { url } = (await start.json()) as { url: string };
		expect(new URL(url).searchParams.get("redirect_uri")).toBe("https://api.picky.day/api/auth/callback/google");

		const redirect = google.approve(url);
		const callback = await call(`/api/auth/callback/google?${new URLSearchParams(redirect)}`, {
			cookie: jar.header(),
			env: secureEnv,
			base,
		});
		expect(callback.status).toBe(302);
		expect(callback.headers.get("location")).toBe("https://app.example.com/done");
		const sessionCookie = sessionCookieLine(callback);
		expect(sessionCookie).toMatch(/__Secure-picky\.session_token=/);
		expect(sessionCookie).toMatch(/;\s*Secure/i);
		expect(sessionCookie).toMatch(/HttpOnly/i);
	});
});

describe("tampered or replayed callbacks", () => {
	async function expectRejected(callback: Response, jar: CookieJar) {
		expect(callback.status).toBe(302);
		const location = new URL(callback.headers.get("location") ?? "", API);
		// Errors go to this API's error page or the already-validated callback, never to a host the caller picked.
		expect([API, APP_ORIGIN]).toContain(location.origin);
		expect(location.searchParams.get("error")).toBeTruthy();
		expect(sessionCookieLine(callback)).toBeUndefined();
		expect((await me(jar)).status).toBe(401);
		expect(await rows(`SELECT id FROM "session"`)).toEqual([]);
		expect(await rows(`SELECT id FROM "user"`)).toEqual([]);
	}

	it("refuses a callback whose state was never issued, without calling Google", async () => {
		const jar = new CookieJar();
		const { authorizationUrl } = await startSignIn(jar);
		const redirect = google.approve(authorizationUrl);
		const callback = await finishSignIn(jar, { code: redirect.code, state: "forged-state-value" });
		await expectRejected(callback, jar);
		expect(google.tokenRequests).toHaveLength(0);
	});

	it("refuses a callback arriving without the browser's state cookie (login CSRF)", async () => {
		const victim = new CookieJar();
		const { authorizationUrl } = await startSignIn(victim);
		const redirect = google.approve(authorizationUrl);

		const otherBrowser = new CookieJar();
		const callback = await finishSignIn(otherBrowser, redirect);
		await expectRejected(callback, otherBrowser);
		expect(google.tokenRequests).toHaveLength(0);
	});

	it("refuses a callback that tries to choose its own redirect target", async () => {
		const jar = new CookieJar();
		const { authorizationUrl } = await startSignIn(jar);
		const redirect = google.approve(authorizationUrl);
		const query = new URLSearchParams({ ...redirect, callbackURL: "https://evil.example/steal", redirectTo: "https://evil.example" });
		const callback = await call(`/api/auth/callback/google?${query}`, { cookie: jar.header() });
		expect(callback.headers.get("location")).not.toContain("evil.example");
		expect(callback.headers.get("location")).toBe(AFTER_LOGIN);
	});

	it("accepts a callback only once", async () => {
		const jar = new CookieJar();
		const { authorizationUrl } = await startSignIn(jar);
		const redirect = google.approve(authorizationUrl);
		const staleCookies = jar.header();

		const first = await finishSignIn(jar, redirect);
		expect(sessionCookieLine(first)).toBeDefined();

		const replay = await call(`/api/auth/callback/google?${new URLSearchParams(redirect)}`, { cookie: staleCookies });
		expect(replay.headers.get("location")).toContain("/api/auth/error");
		expect(sessionCookieLine(replay)).toBeUndefined();
		expect(await rows(`SELECT id FROM "session"`)).toHaveLength(1);
	});

	it("does not sign in when Google reports the user denied access", async () => {
		const jar = new CookieJar();
		const { authorizationUrl } = await startSignIn(jar);
		const { state } = google.approve(authorizationUrl);
		const query = new URLSearchParams({ error: "access_denied", state });
		const callback = await call(`/api/auth/callback/google?${query}`, { cookie: jar.header() });
		jar.absorb(callback);
		await expectRejected(callback, jar);
	});

	it("does not sign in when Google rejects the code exchange", async () => {
		const jar = new CookieJar();
		google.options.failTokenExchange = true;
		const { authorizationUrl } = await startSignIn(jar);
		const callback = await finishSignIn(jar, google.approve(authorizationUrl));
		await expectRejected(callback, jar);
	});
});

describe("current user and sign-out", () => {
	it("answers 401 without a session", async () => {
		const response = await call("/api/me", { origin: APP_ORIGIN });
		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthenticated" });
		expect(response.headers.get("cache-control")).toBe("no-store");
	});

	it("answers 401 for a forged session cookie", async () => {
		const response = await call("/api/me", { cookie: "picky.session_token=forged.value" });
		expect(response.status).toBe(401);
	});

	it("reports no session from Better Auth's own endpoint as well", async () => {
		const response = await call("/api/auth/get-session", { origin: APP_ORIGIN });
		expect(response.status).toBe(200);
		expect(await response.json()).toBeNull();
	});

	it("rejects an expired session and does not extend it", async () => {
		const jar = new CookieJar();
		await signInWithGoogle(jar, google);
		await env.DB.prepare(`UPDATE "session" SET "expiresAt" = ?`).bind(new Date(Date.now() - 60_000).toISOString()).run();
		expect((await me(jar)).status).toBe(401);
	});

	it("only accepts POST for the current-user endpoint to be refused", async () => {
		const response = await call("/api/me", { method: "POST", origin: APP_ORIGIN, body: {} });
		expect(response.status).toBe(405);
	});

	it("ends the session on sign-out, server side as well", async () => {
		const jar = new CookieJar();
		await signInWithGoogle(jar, google);
		const before = jar.header();
		expect((await me(jar)).status).toBe(200);

		const signOut = await call("/api/auth/sign-out", { method: "POST", origin: APP_ORIGIN, cookie: before, body: {} });
		expect(signOut.status).toBe(200);
		jar.absorb(signOut);

		expect((await me(jar)).status).toBe(401);
		// The old cookie must stay dead: the session is deleted, not merely forgotten by the browser.
		expect((await call("/api/me", { origin: APP_ORIGIN, cookie: before })).status).toBe(401);
		expect(await rows(`SELECT id FROM "session"`)).toEqual([]);
	});
});
