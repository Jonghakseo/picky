/**
 * Pure readings of `gh`'s output for the connector card (docs/github-connector-plan.md 4 and 4.3): the login status and the device
 * login's prompt. Nothing here starts a process.
 */

export const REQUIRED_SCOPE = "repo";
export const GITHUB_HOST = "github.com";
export const DEFAULT_DEVICE_URL = "https://github.com/login/device";

export type GhAuthFailureCode = "toolTooOld" | "statusFailed";

export type GhAuthReading =
  | { kind: "signedOut" }
  | { kind: "missingScopes"; login: string; scopes: string[] }
  | { kind: "connected"; login: string; scopes: string[] }
  /** The status could not be read: `gh` is too old for `--json`, could not start, or could not reach GitHub. Not a statement about the account. */
  | { kind: "failed"; code: GhAuthFailureCode; message: string };

export interface GhOutput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  spawnError?: string | undefined;
}

export const GH_AUTH_STATUS_ARGS: readonly string[] = ["auth", "status", "--json", "hosts", "--hostname", GITHUB_HOST];

interface RawEntry {
  state?: unknown;
  active?: unknown;
  login?: unknown;
  scopes?: unknown;
}

/** `gh auth status --json hosts --hostname github.com` (gh 2.81 and later, `MIN_GH_VERSION`). */
export function readAuthStatus(output: GhOutput): GhAuthReading {
  if (output.spawnError !== undefined || output.timedOut) {
    return { kind: "failed", code: "statusFailed", message: output.spawnError ?? "gh did not answer in time." };
  }
  if (/unknown flag: --json/i.test(output.stderr)) {
    return { kind: "failed", code: "toolTooOld", message: "This gh is too old to report its login status. Install a current one." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.stdout);
  } catch {
    return { kind: "failed", code: "statusFailed", message: firstLine(output.stderr) || "gh returned no login status." };
  }
  const hosts = (parsed as { hosts?: unknown } | null)?.hosts;
  const entries = hosts !== null && typeof hosts === "object" ? (hosts as Record<string, unknown>)[GITHUB_HOST] : undefined;
  return readAccount(Array.isArray(entries) ? entries : []);
}

function readAccount(entries: readonly unknown[]): GhAuthReading {
  const accounts = entries.filter((entry): entry is RawEntry => entry !== null && typeof entry === "object");
  const account = accounts.find((entry) => entry.active === true) ?? accounts[0];
  if (!account) return { kind: "signedOut" };
  if (account.state === "timeout") return { kind: "failed", code: "statusFailed", message: "GitHub did not answer." };
  if (account.state !== "success" || typeof account.login !== "string" || account.login === "") return { kind: "signedOut" };
  const scopes = parseScopes(account.scopes);
  return scopes.includes(REQUIRED_SCOPE) ? { kind: "connected", login: account.login, scopes } : { kind: "missingScopes", login: account.login, scopes };
}

/** `gh` prints scopes as one string (`gist, read:org, repo`); accept an array too. */
export function parseScopes(value: unknown): string[] {
  const parts = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,\s]+/) : [];
  return parts
    .filter((part): part is string => typeof part === "string")
    .map((part) => part.trim().replace(/^['"]|['"]$/g, ""))
    .filter((part) => part !== "");
}

export interface LoginPrompt {
  code?: string;
  url?: string;
}

/**
 * The prompt a non-interactive `gh auth login --web` writes before it waits for the browser:
 *
 *     ! First copy your one-time code: ABCD-1234
 *     Open this URL to continue in your web browser: https://github.com/login/device
 *
 * When `gh` put the code on the clipboard itself, the first line is `! One-time code (ABCD-1234) copied to clipboard` (seen with 2.103.3
 * on Windows). Only a `github.com` address is accepted as the URL: the app opens it when the user presses the button.
 */
export function parseLoginPrompt(text: string): LoginPrompt {
  const code = /one-time code(?::\s*|\s+\()([A-Z0-9]{4}-[A-Z0-9]{4})/i.exec(text)?.[1]?.toUpperCase();
  const prompt: LoginPrompt = {};
  if (code) prompt.code = code;
  for (const match of text.matchAll(/https:\/\/[^\s'")]+/g)) {
    try {
      const url = new URL(match[0]);
      if (url.hostname === GITHUB_HOST) {
        prompt.url = url.toString();
        break;
      }
    } catch {
      // Not a URL.
    }
  }
  if (prompt.code && !prompt.url) prompt.url = DEFAULT_DEVICE_URL;
  return prompt;
}

/** The first non-empty line, at most 200 characters: what is safe to show next to a failure. */
export function firstLine(text: string): string {
  const line = text.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => entry !== "") ?? "";
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}
