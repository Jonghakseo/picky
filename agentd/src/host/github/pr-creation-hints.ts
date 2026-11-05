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

/** One key for the ways the same link is written: no query or fragment, no case, no trailing slash. */
function linkKey(url: string): string {
  return url.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
