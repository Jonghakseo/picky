import { extractGithubPullRequestUrls } from "../../artifact-store.js";

/** `gh pr create` as a command, not as words inside an argument: at the start or after a shell separator. */
const GH_PR_CREATE = /(?:^|[\s;&|(])gh\s+pr\s+create\b/;

/**
 * What one projection transaction of a Pickle says about a pull request it may just have opened, as keys the follow service
 * remembers so the same sign is acted on once (`GithubFollowService.pullRequestHinted`):
 *
 * - a finished tool whose command ran `gh pr create`, keyed by its call;
 * - a pull request link in a finished tool's result or in an artifact (a link the conversation named), keyed by the link.
 *
 * These are only signs. The branch lookup still decides which pull request, if any, the Pickle follows, so a link to someone
 * else's pull request links nothing. A snapshot repeats what the session already had and gives none.
 */
export function pullRequestHints(frame: Record<string, unknown>): string[] {
  if (frame.type !== "sessionProjectionTransaction" || !Array.isArray(frame.mutations)) return [];
  const keys = new Set<string>();
  const addLinks = (text: unknown) => {
    if (typeof text !== "string" || !text.includes("/pull/")) return;
    for (const url of extractGithubPullRequestUrls(text)) keys.add(`url:${linkKey(url)}`);
  };
  for (const mutation of frame.mutations) {
    if (!isRecord(mutation)) continue;
    if (mutation.type === "toolUpsert" && isRecord(mutation.tool)) {
      const tool = mutation.tool;
      if (tool.status !== "succeeded" && tool.status !== "failed") continue;
      const command = [tool.preview, tool.argsPreview].filter((text): text is string => typeof text === "string");
      if (tool.status === "succeeded" && typeof tool.toolCallId === "string" && command.some((text) => GH_PR_CREATE.test(text))) keys.add(`tool:${tool.toolCallId}`);
      // `gh pr create` that fails because the branch has a pull request already prints its link too.
      addLinks(tool.resultPreview);
    } else if (mutation.type === "artifactUpsert" && isRecord(mutation.artifact)) {
      addLinks(mutation.artifact.url);
    } else if (mutation.type === "artifactsSet" && Array.isArray(mutation.artifacts)) {
      for (const artifact of mutation.artifacts) if (isRecord(artifact)) addLinks(artifact.url);
    }
  }
  return [...keys];
}

/** A hint to re-read an existing link, never evidence of a merge or grounds to follow another PR. */
export interface PrChangeHint {
  key: string;
  reopen: boolean;
  number?: number;
  repo?: string;
}

/** A running merge can switch branches before its completion reaches the Host. Only success requests a read. */
export function prChangeHints(frame: Record<string, unknown>): { changes: PrChangeHint[]; merges: Map<string, PrChangeHint[] | null> } {
  const changes: PrChangeHint[] = [];
  const merges = new Map<string, PrChangeHint[] | null>();
  if (frame.type !== "sessionProjectionTransaction" || !Array.isArray(frame.mutations)) return { changes, merges };
  for (const mutation of frame.mutations) {
    if (!isRecord(mutation) || mutation.type !== "toolUpsert" || !isRecord(mutation.tool)) continue;
    const tool = mutation.tool;
    if (tool.name !== "bash" || typeof tool.toolCallId !== "string" || tool.toolCallId.startsWith("user-bash-")) continue;
    const key = `change:${tool.toolCallId}`;
    if (tool.status !== "running") merges.set(key, null);
    if (tool.status !== "running" && tool.status !== "succeeded") continue;
    for (const commandPart of directCommands(tool.argsPreview)) {
      const change = changedPullRequest(commandPart);
      if (!change) continue;
      if (tool.status === "succeeded") changes.push({ key, ...change });
      else if (/^gh\s+pr\s+merge\b/.test(commandPart)) merges.set(key, [...(merges.get(key) ?? []), { key, ...change }]);
    }
  }
  return { changes, merges };
}

// Ignore quoted arguments, output and scripts whose control flow we cannot infer.
function directCommands(args: unknown): string[] {
  if (typeof args !== "string" || !/\b(?:git|gh)\b/.test(args)) return [];
  const command = bashCommand(args);
  if (!command) return [];
  const plain = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "_");
  if (/<<|[|;\n"']/.test(plain)) return [];
  return plain.split("&&").map((part) => part.trim());
}

function bashCommand(args: string): string | undefined {
  if (!args.startsWith("{")) return args;
  try {
    const value: unknown = JSON.parse(args);
    return isRecord(value) && typeof value.command === "string" && value.runInBackground !== true ? value.command : undefined;
  } catch {
    return undefined; // A truncated preview is not a complete command.
  }
}

function changedPullRequest(command: string): Omit<PrChangeHint, "key"> | undefined {
  if (/^git\s+push(?:\s|$)/.test(command) && !/(?:^|\s)(?:--dry-run|-n)(?:\s|$)/.test(command)) return { reopen: false };
  const match = /^gh\s+pr\s+(merge|close|reopen|review)(?:\s|$)/.exec(command);
  if (!match) return undefined;
  const url = /\shttps:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i.exec(command);
  const repo = url?.[1] ?? /\s(?:-R|--repo)(?:\s+|=)([\w.-]+\/[\w.-]+)/.exec(command)?.[1];
  const number = url?.[2] ?? /\s(\d+)(?:\s|$)/.exec(command)?.[1];
  return { reopen: match[1] === "reopen", ...(repo ? { repo } : {}), ...(number ? { number: Number(number) } : {}) };
}

/** One key for the ways the same link is written: no query or fragment, no case, no trailing slash. */
function linkKey(url: string): string {
  return url.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
