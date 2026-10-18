import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { BackendConfig } from "./config.ts";

const SECONDS_PER_DAY = 60 * 60 * 24;

/**
 * Provider tokens are never needed: Picky only asks Google who the person is
 * and does not call Google APIs for them. Dropping the tokens before they reach
 * D1 means a leaked database holds no credential for the user's Google account.
 */
const withoutProviderTokens = async (account: Record<string, unknown>) => ({
	data: {
		...account,
		accessToken: null,
		refreshToken: null,
		idToken: null,
		accessTokenExpiresAt: null,
		refreshTokenExpiresAt: null,
	},
});

/**
 * Better Auth options shared by the Worker and the schema generator, so the
 * migrations always describe exactly the tables the Worker uses.
 */
export function buildAuthOptions(
	config: BackendConfig,
	database: BetterAuthOptions["database"],
): BetterAuthOptions {
	return {
		appName: "Picky",
		baseURL: config.baseURL,
		basePath: "/api/auth",
		secret: config.authSecret,
		database,
		// Origins that may be named in callbackURL, errorCallbackURL, and so on.
		// This is the open-redirect allowlist. Do not add wildcards.
		trustedOrigins: [...config.allowedOrigins],
		telemetry: { enabled: false },
		// Google is the only way in. Email and password sign-in stays off.
		emailAndPassword: { enabled: false },
		socialProviders: {
			google: {
				clientId: config.googleClientId,
				clientSecret: config.googleClientSecret,
				// Only the server code flow is supported, not client-submitted ID tokens.
				disableIdTokenSignIn: true,
				// Identity only: no refresh token and no incremental Google API scopes.
				includeGrantedScopes: false,
				prompt: "select_account",
			},
		},
		hooks: {
			before: createAuthMiddleware(async (ctx) => {
				if (ctx.path !== "/sign-in/social") return;
				// Better Auth otherwise lets the caller request extra Google permissions.
				if (ctx.body?.scopes !== undefined || ctx.body?.additionalParams !== undefined) {
					throw new APIError("BAD_REQUEST", {
						code: "IDENTITY_ONLY_SIGN_IN",
						message: "Custom OAuth scopes and authorization parameters are not supported.",
					});
				}
			}),
			// Signing in again replaces the session this browser already held. Better
			// Auth would otherwise leave the old row valid for up to 7 days: the device
			// list would show this browser twice and a copied old cookie would still work.
			after: createAuthMiddleware(async (ctx) => {
				if (ctx.path !== "/callback/:id") return;
				const newToken = ctx.context.newSession?.session.token;
				if (!newToken) return;
				try {
					const previousToken = await ctx.getSignedCookie(
						ctx.context.authCookies.sessionToken.name,
						ctx.context.secret,
					);
					if (previousToken && previousToken !== newToken) {
						await ctx.context.internalAdapter.deleteSession(previousToken);
					}
				} catch (error) {
					// A leftover old session is a cleanup miss, not a failed sign-in.
					console.error("Previous session cleanup failed", error instanceof Error ? error.name : "unknown");
				}
			}),
		},
		// Used only by DELETE /api/me, which first requires a recent sign-in. The
		// Better Auth /delete-user route itself stays closed by the router allowlist.
		user: { deleteUser: { enabled: true } },
		account: {
			accountLinking: { enabled: false },
			storeAccountCookie: false,
			storeStateStrategy: "database",
		},
		session: {
			expiresIn: 7 * SECONDS_PER_DAY,
			updateAge: SECONDS_PER_DAY,
			// No cookie cache: a sign-out or revoked session takes effect on the next request.
			cookieCache: { enabled: false },
		},
		rateLimit: {
			enabled: true,
			storage: "database",
			window: 60,
			max: 120,
			customRules: {
				"/sign-in/social": { window: 60, max: 10 },
				"/callback/google": { window: 60, max: 20 },
			},
		},
		advanced: {
			useSecureCookies: config.secureCookies,
			cookiePrefix: "picky",
			// The production Cloudflare edge overwrites this header. Local dev is not that trust boundary.
			ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
		},
		databaseHooks: {
			account: {
				create: { before: withoutProviderTokens },
				update: { before: withoutProviderTokens },
			},
		},
	};
}
