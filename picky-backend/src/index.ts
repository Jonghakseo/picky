import { createAuth } from "./auth.ts";
import { type BackendConfig, loadConfig } from "./config.ts";
import type { BackendEnv } from "./env.ts";
import { isStateChanging, json, preflight, withBaselineHeaders, withCors } from "./http.ts";

/**
 * Only these Better Auth endpoints are reachable. Everything else Better Auth
 * ships (account linking, user updates, token access, session listing) stays
 * closed because Picky needs sign-in, sign-out, and "who am I" and nothing more.
 */
const AUTH_ROUTES: ReadonlySet<string> = new Set([
	"POST /sign-in/social",
	"GET /callback/google",
	"GET /get-session",
	"POST /sign-out",
	"GET /error",
	"GET /ok",
]);

const AUTH_PREFIX = "/api/auth";

export default {
	async fetch(request: Request, env: BackendEnv): Promise<Response> {
		try {
			return withBaselineHeaders(await route(request, env));
		} catch (error) {
			console.error("Unhandled backend error", error instanceof Error ? error.name : "unknown");
			return json({ error: "internal_error" }, 500);
		}
	},
} satisfies ExportedHandler<BackendEnv>;

async function route(request: Request, env: BackendEnv): Promise<Response> {
	const { pathname } = new URL(request.url);

	if (pathname === "/health") return health(request, env);
	if (!pathname.startsWith("/api/")) return notFound();

	const loaded = loadConfig(env);
	if (!loaded.ok) {
		// Names the settings only, never their values.
		console.error("Backend is not configured", loaded.problems);
		return json({ error: "backend_not_configured" }, 503);
	}
	const { config } = loaded;

	const origin = request.headers.get("origin");
	const originAllowed = origin !== null && config.allowedOrigins.includes(origin);
	if (origin !== null && !originAllowed) return json({ error: "origin_not_allowed" }, 403);
	if (isStateChanging(request.method) && origin === null) {
		// Browsers always send Origin on cross-origin and same-origin writes.
		return json({ error: "origin_required" }, 403);
	}

	if (request.method === "OPTIONS") {
		return origin === null ? new Response(null, { status: 204 }) : preflight(origin);
	}

	const response = await routeApi(request, env, config, pathname);
	return withCors(response, originAllowed ? origin : null);
}

async function routeApi(
	request: Request,
	env: BackendEnv,
	config: BackendConfig,
	pathname: string,
): Promise<Response> {
	if (pathname === "/api/me") return currentUser(request, env, config);

	if (pathname.startsWith(`${AUTH_PREFIX}/`)) {
		const subPath = pathname.slice(AUTH_PREFIX.length);
		if (!AUTH_ROUTES.has(`${request.method} ${subPath}`)) return notFound();
		// Rate limiting is keyed by this address. Without it Better Auth would
		// skip limiting, so refuse instead of failing open.
		if (!request.headers.get("cf-connecting-ip")) {
			return json({ error: "client_address_unavailable" }, 400);
		}
		return createAuth(env, config).handler(request);
	}
	return notFound();
}

async function currentUser(request: Request, env: BackendEnv, config: BackendConfig): Promise<Response> {
	if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
	const session = await createAuth(env, config).api.getSession({ headers: request.headers });
	if (!session) return json({ error: "unauthenticated" }, 401);
	const { user } = session;
	return json({
		user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
		session: { expiresAt: new Date(session.session.expiresAt).toISOString() },
	});
}

async function health(request: Request, env: BackendEnv): Promise<Response> {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return json({ error: "method_not_allowed" }, 405, { allow: "GET, HEAD" });
	}
	const configured = loadConfig(env).ok;
	const database = await env.DB.prepare("SELECT 1").first().then(
		() => true,
		() => false,
	);
	const healthy = configured && database;
	return json(
		{
			status: healthy ? "ok" : "unavailable",
			auth: configured ? "configured" : "not_configured",
			database: database ? "ok" : "unavailable",
		},
		healthy ? 200 : 503,
	);
}

function notFound(): Response {
	return json({ error: "not_found" }, 404);
}
