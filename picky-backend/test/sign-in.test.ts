import { beforeEach, describe, expect, it } from "vitest";
import { API, APP_ORIGIN, call, CookieJar, EVIL_ORIGIN, muteLogs, resetDatabase, rows } from "./support/harness.ts";
import { AFTER_LOGIN, startSignIn } from "./support/login.ts";

beforeEach(() => {
	muteLogs();
	return resetDatabase();
});

describe("starting Google sign-in", () => {
	it("sends the browser to Google with the exact callback, PKCE challenge, and state", async () => {
		const jar = new CookieJar();
		const { response, authorizationUrl } = await startSignIn(jar);

		expect(response.status).toBe(200);
		const url = new URL(authorizationUrl);
		expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
		expect(url.searchParams.get("client_id")).toBe("test-client-id.apps.googleusercontent.com");
		expect(url.searchParams.get("redirect_uri")).toBe(`${API}/api/auth/callback/google`);
		expect(url.searchParams.get("response_type")).toBe("code");
		expect(url.searchParams.get("code_challenge_method")).toBe("S256");
		expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(url.searchParams.get("state")?.length).toBeGreaterThanOrEqual(16);
		expect(url.searchParams.get("prompt")).toBe("select_account");
	});

	it("asks for identity scopes only and no offline access to Google", async () => {
		const { authorizationUrl } = await startSignIn(new CookieJar());
		const url = new URL(authorizationUrl);
		expect(new Set(url.searchParams.get("scope")?.split(" "))).toEqual(new Set(["openid", "email", "profile"]));
		expect(url.searchParams.get("access_type")).toBeNull();
		expect(url.searchParams.has("include_granted_scopes")).toBe(false);
	});

	it("keeps the state in a HttpOnly cookie, not in a script-readable place", async () => {
		const { response } = await startSignIn(new CookieJar());
		const stateCookie = response.headers.getSetCookie().find((line) => /state/.test(line));
		expect(stateCookie).toBeDefined();
		expect(stateCookie).toMatch(/HttpOnly/i);
		expect(stateCookie).toMatch(/SameSite=Lax/i);
		expect(stateCookie).not.toMatch(/;\s*Secure/i); // plain-http localhost only
	});

	it("gives every attempt its own state and PKCE challenge", async () => {
		const first = new URL((await startSignIn(new CookieJar())).authorizationUrl);
		const second = new URL((await startSignIn(new CookieJar())).authorizationUrl);
		expect(first.searchParams.get("state")).not.toBe(second.searchParams.get("state"));
		expect(first.searchParams.get("code_challenge")).not.toBe(second.searchParams.get("code_challenge"));
	});

	it("accepts a relative callback path", async () => {
		const { response } = await startSignIn(new CookieJar(), "/signed-in");
		expect(response.status).toBe(200);
	});

	it.each([
		{ scopes: ["https://www.googleapis.com/auth/drive"] },
		{ additionalParams: { access_type: "offline", prompt: "consent" } },
	])("refuses custom OAuth permissions and authorization parameters: %j", async (overrides) => {
		const response = await call("/api/auth/sign-in/social", {
			method: "POST",
			origin: APP_ORIGIN,
			body: { provider: "google", callbackURL: AFTER_LOGIN, ...overrides },
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ code: "IDENTITY_ONLY_SIGN_IN" });
		expect(response.headers.getSetCookie()).toEqual([]);
	});

	it("refuses direct ID-token sign-in instead of bypassing the code flow", async () => {
		const response = await call("/api/auth/sign-in/social", {
			method: "POST",
			origin: APP_ORIGIN,
			body: { provider: "google", idToken: { token: "direct-token-submission" } },
		});
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({ code: "ID_TOKEN_NOT_SUPPORTED" });
		expect(response.headers.getSetCookie()).toEqual([]);
	});
});

describe("open redirect defense", () => {
	const start = (body: Record<string, unknown>) =>
		call("/api/auth/sign-in/social", { method: "POST", origin: APP_ORIGIN, body: { provider: "google", ...body } });

	it.each([
		["an external callback", { callbackURL: `${EVIL_ORIGIN}/steal` }],
		["a protocol-relative callback", { callbackURL: "//evil.example/steal" }],
		["a backslash trick callback", { callbackURL: "/\\evil.example" }],
		["an allowed host with a different port", { callbackURL: "http://localhost:5174/done" }],
		["a look-alike host", { callbackURL: "http://localhost:5173.evil.example/done" }],
		["a javascript URL", { callbackURL: "javascript:alert(1)" }],
		["an external error callback", { callbackURL: AFTER_LOGIN, errorCallbackURL: `${EVIL_ORIGIN}/oops` }],
		["an external new-user callback", { callbackURL: AFTER_LOGIN, newUserCallbackURL: `${EVIL_ORIGIN}/welcome` }],
	])("refuses %s", async (_name, body) => {
		const response = await start(body);
		expect(response.status).toBe(403);
		expect(response.headers.getSetCookie()).toEqual([]);
		expect(await rows(`SELECT id FROM "verification"`)).toEqual([]);
	});
});

describe("sign-in methods other than Google", () => {
	it("refuses a provider that is not configured", async () => {
		const response = await call("/api/auth/sign-in/social", {
			method: "POST",
			origin: APP_ORIGIN,
			body: { provider: "github", callbackURL: AFTER_LOGIN },
		});
		expect(response.status).toBeGreaterThanOrEqual(400);
		expect(response.status).toBeLessThan(500);
		expect(await rows(`SELECT id FROM "verification"`)).toEqual([]);
	});
});
