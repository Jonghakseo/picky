import { APP_ORIGIN, call, CookieJar } from "./harness.ts";
import { ALICE, type FakeGoogle, type GoogleProfile } from "./fake-google.ts";

export const AFTER_LOGIN = `${APP_ORIGIN}/signed-in`;

/** Starts Google sign-in the way a browser client does and keeps the cookies it receives. */
export async function startSignIn(jar: CookieJar, callbackURL: string = AFTER_LOGIN) {
	const response = await call("/api/auth/sign-in/social", {
		method: "POST",
		origin: APP_ORIGIN,
		cookie: jar.header(),
		body: { provider: "google", callbackURL },
	});
	jar.absorb(response);
	const { url } = (await response.clone().json()) as { url: string };
	return { response, authorizationUrl: url };
}

/** Hits the callback URL Google would redirect the browser to. */
export async function finishSignIn(jar: CookieJar, redirect: { code: string; state: string }) {
	const query = new URLSearchParams({ code: redirect.code, state: redirect.state });
	const response = await call(`/api/auth/callback/google?${query}`, { cookie: jar.header() });
	jar.absorb(response);
	return response;
}

/** Whole happy path: start, approve at the fake Google, return to the callback. */
export async function signInWithGoogle(
	jar: CookieJar,
	google: FakeGoogle,
	profile: GoogleProfile = ALICE,
	callbackURL: string = AFTER_LOGIN,
) {
	const { authorizationUrl } = await startSignIn(jar, callbackURL);
	const redirect = google.approve(authorizationUrl, profile);
	return finishSignIn(jar, redirect);
}
