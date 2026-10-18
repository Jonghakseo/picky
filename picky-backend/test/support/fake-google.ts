import { vi } from "vitest";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const KEY_ID = "fake-google-key-1";

export interface GoogleProfile {
	sub: string;
	email: string;
	name: string;
	picture?: string;
	emailVerified?: boolean;
}

export const ALICE: GoogleProfile = {
	sub: "google-sub-alice",
	email: "alice@example.com",
	name: "Alice Kim",
	picture: "https://lh3.googleusercontent.com/alice",
	emailVerified: true,
};

interface IssuedCode {
	codeChallenge: string;
	redirectUri: string;
	profile: GoogleProfile;
}

export interface FakeGoogle {
	/** Plays the user approving the consent screen. Returns the redirect Google would send. */
	approve(authorizationUrl: string, profile?: GoogleProfile): { code: string; state: string; redirectUri: string };
	/** Every request that reached the fake token endpoint. */
	tokenRequests: URLSearchParams[];
	/** Token endpoint adjustments for failure scenarios. */
	options: { failTokenExchange?: boolean };
}

function base64url(input: ArrayBuffer | string): string {
	const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function s256(verifier: string): Promise<string> {
	return base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
}

/**
 * Stands in for Google over HTTP only. It issues RS256 ID tokens signed with a
 * throwaway key, serves the matching JWKS, and enforces what Google enforces on
 * the token endpoint (client secret, redirect URI, one-time code, PKCE). Any
 * other outbound request fails the test. Better Auth 1.7 reads the profile from
 * the ID token without checking its signature in the code flow, so the JWKS
 * route exists only to keep the fake faithful if that ever changes.
 */
export async function installFakeGoogle(clientId: string, clientSecret: string): Promise<FakeGoogle> {
	const keyPair = (await crypto.subtle.generateKey(
		{ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
	const publicJwk = { ...(await crypto.subtle.exportKey("jwk", keyPair.publicKey)), kid: KEY_ID, alg: "RS256", use: "sig" };

	const issued = new Map<string, IssuedCode>();
	const fake: FakeGoogle = {
		tokenRequests: [],
		options: {},
		approve(authorizationUrl, profile = ALICE) {
			const url = new URL(authorizationUrl);
			const redirectUri = url.searchParams.get("redirect_uri") ?? "";
			const state = url.searchParams.get("state") ?? "";
			const code = `fake-code-${issued.size + 1}`;
			issued.set(code, { codeChallenge: url.searchParams.get("code_challenge") ?? "", redirectUri, profile });
			return { code, state, redirectUri };
		},
	};

	async function signIdToken(profile: GoogleProfile): Promise<string> {
		const now = Math.floor(Date.now() / 1000);
		const header = base64url(JSON.stringify({ alg: "RS256", kid: KEY_ID, typ: "JWT" }));
		const payload = base64url(
			JSON.stringify({
				iss: "https://accounts.google.com",
				aud: clientId,
				sub: profile.sub,
				email: profile.email,
				email_verified: profile.emailVerified ?? true,
				name: profile.name,
				picture: profile.picture,
				iat: now,
				exp: now + 3600,
			}),
		);
		const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(`${header}.${payload}`));
		return `${header}.${payload}.${base64url(signature)}`;
	}

	async function tokenEndpoint(body: URLSearchParams, authorization: string | null): Promise<Response> {
		fake.tokenRequests.push(body);
		const invalidGrant = () => Response.json({ error: "invalid_grant" }, { status: 400 });
		if (fake.options.failTokenExchange) return invalidGrant();

		const basic = authorization?.startsWith("Basic ") ? atob(authorization.slice(6)) : null;
		const presentedId = body.get("client_id") ?? basic?.split(":")[0];
		const presentedSecret = body.get("client_secret") ?? basic?.split(":")[1];
		if (presentedId !== clientId || presentedSecret !== clientSecret) {
			return Response.json({ error: "invalid_client" }, { status: 401 });
		}
		if (body.get("grant_type") !== "authorization_code") return invalidGrant();

		const code = body.get("code") ?? "";
		const entry = issued.get(code);
		issued.delete(code); // an authorization code works once
		if (!entry) return invalidGrant();
		if (body.get("redirect_uri") !== entry.redirectUri) return invalidGrant();
		const verifier = body.get("code_verifier");
		if (!verifier || (await s256(verifier)) !== entry.codeChallenge) return invalidGrant();

		return Response.json({
			access_token: "fake-google-access-token",
			// A real Google response may carry these. The backend must not persist them.
			refresh_token: "fake-google-refresh-token",
			expires_in: 3600,
			token_type: "Bearer",
			scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile",
			id_token: await signIdToken(entry.profile),
		});
	}

	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const request = new Request(input, init);
		const url = request.url;
		if (url === JWKS_URL) return Response.json({ keys: [publicJwk] });
		if (url === TOKEN_URL) {
			return tokenEndpoint(new URLSearchParams(new TextDecoder().decode(await request.arrayBuffer())), request.headers.get("authorization"));
		}
		throw new Error(`Unexpected outbound request in test: ${url}`);
	});

	return fake;
}
