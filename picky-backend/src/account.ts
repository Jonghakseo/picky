import type { PickyAuth } from "./auth.ts";
import { json } from "./http.ts";

/**
 * Deleting the account needs a session created by a Google sign-in this recent.
 * This is not forced re-authentication: with `prompt=select_account`, a browser
 * that is still signed in to Google passes by choosing the account. A session
 * left on an old or lost device cannot erase the account, but someone holding an
 * unlocked device with a live Google browser session can.
 */
export const ACCOUNT_DELETION_SIGN_IN_WINDOW_MS = 15 * 60 * 1000;

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

type Route =
	| { kind: "profile" }
	| { kind: "delete_account" }
	| { kind: "list_sessions" }
	| { kind: "revoke_other_sessions" }
	| { kind: "revoke_session"; id: string }
	| { kind: "method_not_allowed"; allow: string }
	| { kind: "not_found" };

function matchRoute(method: string, pathname: string): Route {
	const methodIs = (allowed: string) => method === allowed;
	switch (pathname) {
		case "/api/me":
			if (methodIs("GET")) return { kind: "profile" };
			if (methodIs("DELETE")) return { kind: "delete_account" };
			return { kind: "method_not_allowed", allow: "GET, DELETE" };
		case "/api/me/sessions":
			return methodIs("GET") ? { kind: "list_sessions" } : { kind: "method_not_allowed", allow: "GET" };
		case "/api/me/sessions/revoke-others":
			return methodIs("POST") ? { kind: "revoke_other_sessions" } : { kind: "method_not_allowed", allow: "POST" };
	}
	const prefix = "/api/me/sessions/";
	const id = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : "";
	if (!SESSION_ID.test(id)) return { kind: "not_found" };
	return methodIs("DELETE") ? { kind: "revoke_session", id } : { kind: "method_not_allowed", allow: "DELETE" };
}

/**
 * Self-service account management for the signed-in person: who they are,
 * where they are signed in, signing other devices out, and deleting the
 * account. Session tokens never leave the server; devices are named by the
 * session ID instead.
 */
export async function routeAccount(request: Request, auth: PickyAuth, pathname: string): Promise<Response> {
	const route = matchRoute(request.method, pathname);
	if (route.kind === "not_found") return json({ error: "not_found" }, 404);
	if (route.kind === "method_not_allowed") {
		return json({ error: "method_not_allowed" }, 405, { allow: route.allow });
	}

	const { headers: refreshed, response: current } = await auth.api.getSession({
		headers: request.headers,
		returnHeaders: true,
	});
	if (!current) return json({ error: "unauthenticated" }, 401);

	const response = await respond(route, request, auth, current);
	// Better Auth extends a session once it is older than `updateAge` and hands
	// back a fresh cookie. Forward it, or the cookie dies at the original expiry
	// while the server already reports a later one. Responses that set their own
	// cookies (sign-out, deletion) keep those instead.
	if (response.ok && response.headers.getSetCookie().length === 0) withSetCookies(response, refreshed);
	return response;
}

type Current = NonNullable<Awaited<ReturnType<PickyAuth["api"]["getSession"]>>>;
type AccountRoute = Exclude<Route, { kind: "method_not_allowed" | "not_found" }>;

async function respond(route: AccountRoute, request: Request, auth: PickyAuth, current: Current): Promise<Response> {
	const userId = current.user.id;
	switch (route.kind) {
		case "profile": {
			const { user } = current;
			return json({
				user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null },
				session: { expiresAt: new Date(current.session.expiresAt).toISOString() },
			});
		}
		case "list_sessions": {
			const sessions = await activeSessions(auth, userId);
			return json({
				sessions: sessions
					.map((session) => ({
						id: session.id,
						current: session.id === current.session.id,
						createdAt: iso(session.createdAt),
						updatedAt: iso(session.updatedAt),
						expiresAt: iso(session.expiresAt),
						ipAddress: session.ipAddress ?? null,
						userAgent: session.userAgent ?? null,
					}))
					.sort((a, b) => Number(b.current) - Number(a.current) || b.createdAt.localeCompare(a.createdAt)),
			});
		}
		case "revoke_session": {
			const target = (await activeSessions(auth, userId)).find((session) => session.id === route.id);
			// Another person's session ID is indistinguishable from an unknown one.
			if (!target) return json({ error: "session_not_found" }, 404);
			if (target.id === current.session.id) {
				// Same as signing out here, including clearing this browser's cookies.
				const signOut = await auth.api.signOut({ headers: request.headers, asResponse: true });
				if (!signOut.ok) {
					console.error("Session sign-out failed", signOut.status);
					return json({ error: "internal_error" }, 500);
				}
				return withSetCookies(json({ revoked: 1, current: true }), signOut);
			}
			const { internalAdapter } = await auth.$context;
			await internalAdapter.deleteSession(target.token);
			return json({ revoked: 1, current: false });
		}
		case "revoke_other_sessions": {
			const others = (await activeSessions(auth, userId)).filter((session) => session.id !== current.session.id);
			const { internalAdapter } = await auth.$context;
			await Promise.all(others.map((session) => internalAdapter.deleteSession(session.token)));
			return json({ revoked: others.length });
		}
		case "delete_account": {
			const signedInAt = new Date(current.session.createdAt).getTime();
			if (Date.now() - signedInAt > ACCOUNT_DELETION_SIGN_IN_WINDOW_MS) {
				return json({ error: "recent_sign_in_required" }, 403);
			}
			// Better Auth's deleteUser removes the sessions and the Google link
			// explicitly before the user row (D1 `on delete cascade` is only a backstop),
			// and the response expires this browser's session cookie.
			const deleted = await auth.api.deleteUser({ headers: request.headers, body: {}, asResponse: true });
			if (!deleted.ok) {
				console.error("Account deletion failed", deleted.status);
				return json({ error: "internal_error" }, 500);
			}
			return withSetCookies(json({ deleted: true }), deleted);
		}
	}
}

async function activeSessions(auth: PickyAuth, userId: string) {
	const { internalAdapter } = await auth.$context;
	const now = Date.now();
	return (await internalAdapter.listSessions(userId)).filter(
		(session) => new Date(session.expiresAt).getTime() > now,
	);
}

function iso(value: Date | string): string {
	return new Date(value).toISOString();
}

function withSetCookies(response: Response, source: Response | Headers): Response {
	const headers = source instanceof Headers ? source : source.headers;
	for (const line of headers.getSetCookie()) response.headers.append("set-cookie", line);
	return response;
}
