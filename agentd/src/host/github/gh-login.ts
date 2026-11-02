import { GITHUB_HOST, REQUIRED_SCOPE, firstLine, parseLoginPrompt, type LoginPrompt } from "./gh-auth-policy.js";
import type { StreamSpawner } from "./gh-process.js";

/**
 * The device login the card runs (docs/github-connector-plan.md 4.3 and 4.4): `gh auth login --web`, or `gh auth refresh` to add the
 * `repo` scope. `gh` runs with no terminal and `GH_BROWSER=true`, so it never opens a browser and never waits for Enter: it prints a
 * one-time code and a URL, which are handed to `onPrompt`, then waits for the user to approve in the browser. The app opens the URL
 * when the user presses the button. `gh` stores the token itself; Picky never sees it.
 */

export type LoginPurpose = "login" | "scopes";

export const LOGIN_TIMEOUT_MS = 5 * 60_000;

export function loginArguments(purpose: LoginPurpose): string[] {
  return purpose === "login"
    ? ["auth", "login", "--web", "--hostname", GITHUB_HOST, "--git-protocol", "https", "--skip-ssh-key"]
    : ["auth", "refresh", "--hostname", GITHUB_HOST, "--scopes", REQUIRED_SCOPE];
}

export type GhLoginOutcome =
  | { kind: "succeeded" }
  | { kind: "failed"; message: string }
  | { kind: "timedOut" }
  | { kind: "cancelled" };

export interface GhLoginRequest {
  spawner: StreamSpawner;
  ghPath: string;
  env: NodeJS.ProcessEnv;
  /** `gh` runs here: the user's home, not a repository. */
  cwd: string;
  purpose: LoginPurpose;
  timeoutMs?: number;
  /** Called when the code (and URL) are known, and again if they change. */
  onPrompt: (prompt: LoginPrompt) => void;
}

export interface GhLoginRun {
  cancel(): void;
  done: Promise<GhLoginOutcome>;
}

export function startGhLogin(request: GhLoginRequest): GhLoginRun {
  let output = "";
  let lastCode: string | undefined;
  let reason: "cancelled" | "timedOut" | undefined;
  const handle = request.spawner({ command: request.ghPath, args: loginArguments(request.purpose), env: request.env, cwd: request.cwd }, (text) => {
    output += text;
    const prompt = parseLoginPrompt(output);
    if (prompt.code !== undefined && prompt.code !== lastCode) {
      lastCode = prompt.code;
      request.onPrompt(prompt);
    }
  });
  const timer = setTimeout(() => {
    reason ??= "timedOut";
    handle.kill();
  }, request.timeoutMs ?? LOGIN_TIMEOUT_MS);
  const done = handle.done.then((exit): GhLoginOutcome => {
    clearTimeout(timer);
    if (reason === "cancelled") return { kind: "cancelled" };
    if (reason === "timedOut") return { kind: "timedOut" };
    if (exit.spawnError !== undefined) return { kind: "failed", message: `gh could not start: ${exit.spawnError}` };
    if (exit.exitCode === 0) return { kind: "succeeded" };
    return { kind: "failed", message: failureMessage(exit.stderr || exit.stdout) };
  });
  return {
    cancel: () => {
      reason ??= "cancelled";
      handle.kill();
    },
    done,
  };
}

/** The last useful line of what `gh` said, without the code line (the code is not a secret, but it is not a reason either). */
function failureMessage(text: string): string {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "" && !/one-time code|Open this URL/i.test(line));
  return firstLine(lines.at(-1) ?? "") || "gh stopped before the login finished.";
}
