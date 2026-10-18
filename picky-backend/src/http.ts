const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function isStateChanging(method: string): boolean {
	return !SAFE_METHODS.has(method.toUpperCase());
}

/** JSON error or data response that browsers and proxies must not cache. */
export function json(body: unknown, status = 200, headers: HeadersInit = {}): Response {
	const response = new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json; charset=utf-8", ...headers },
	});
	return withBaselineHeaders(response);
}

/** Adds the headers every response from this Worker carries. Returns a mutable copy. */
export function withBaselineHeaders(response: Response): Response {
	const copy = new Response(response.body, response);
	copy.headers.set("cache-control", "no-store");
	copy.headers.set("x-content-type-options", "nosniff");
	return copy;
}

const ALLOWED_METHODS = "GET, POST, DELETE, OPTIONS";
const ALLOWED_HEADERS = "content-type";

/** Credentialed CORS headers for one exact, already-validated origin. */
export function withCors(response: Response, origin: string | null): Response {
	if (origin === null) return response;
	const copy = new Response(response.body, response);
	copy.headers.set("access-control-allow-origin", origin);
	copy.headers.set("access-control-allow-credentials", "true");
	copy.headers.append("vary", "Origin");
	return copy;
}

export function preflight(origin: string): Response {
	return withCors(
		new Response(null, {
			status: 204,
			headers: {
				"access-control-allow-methods": ALLOWED_METHODS,
				"access-control-allow-headers": ALLOWED_HEADERS,
				"access-control-max-age": "600",
			},
		}),
		origin,
	);
}
