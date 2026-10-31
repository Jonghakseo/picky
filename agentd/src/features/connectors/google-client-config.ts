/**
 * Where the Google OAuth client comes from: the environment for development, else Picky's bundled
 * production Desktop client.
 *
 * Order: `PICKY_GOOGLE_OAUTH_CLIENT_ID` + `PICKY_GOOGLE_OAUTH_CLIENT_SECRET`, then
 * `PICKY_GOOGLE_OAUTH_CLIENT_FILE` (a Google `client_secret.json` with an `installed` object; development
 * only), then the bundled values below.
 */
import { readFileSync } from "node:fs";

export interface GoogleOAuthClient {
  clientId: string;
  /** Desktop clients may have none. Sent with the token request when present. */
  clientSecret?: string;
}

/**
 * Picky's production Desktop client ("Picky Mac App Connectors" in Google Cloud project `czcz-init`,
 * marked for AI-powered agents). Google treats an installed app's secret as non-confidential (RFC 8252
 * public client), so it ships in the app. Both empty would mean "not configured".
 */
export const BUNDLED_GOOGLE_OAUTH_CLIENT = {
  clientId: "17681375637-ikdf6noca73q270cs5dv6020nuapjang.apps.googleusercontent.com",
  clientSecret: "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",
} as const;

export function resolveGoogleOAuthClient(
  env: NodeJS.ProcessEnv = process.env,
  bundled: { clientId: string; clientSecret: string } = BUNDLED_GOOGLE_OAUTH_CLIENT,
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): GoogleOAuthClient | undefined {
  const envId = env.PICKY_GOOGLE_OAUTH_CLIENT_ID?.trim();
  if (envId) return withSecret(envId, env.PICKY_GOOGLE_OAUTH_CLIENT_SECRET);

  const file = env.PICKY_GOOGLE_OAUTH_CLIENT_FILE?.trim();
  if (file) {
    try {
      const parsed = JSON.parse(readFile(file)) as { installed?: { client_id?: unknown; client_secret?: unknown } };
      const id = parsed.installed?.client_id;
      const secret = parsed.installed?.client_secret;
      if (typeof id === "string" && id.trim() !== "") return withSecret(id.trim(), typeof secret === "string" ? secret : undefined);
    } catch {
      // An unreadable development file falls through to the bundled client.
    }
  }

  return bundled.clientId.trim() === "" ? undefined : withSecret(bundled.clientId.trim(), bundled.clientSecret);
}

function withSecret(clientId: string, secret: string | undefined): GoogleOAuthClient {
  const trimmed = secret?.trim();
  return trimmed ? { clientId, clientSecret: trimmed } : { clientId };
}
