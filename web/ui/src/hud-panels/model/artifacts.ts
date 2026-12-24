/**
 * The files a Pickle saved, and the rules for tool and artifact labels: PickySessionArtifactsView.swift, PickyArtifactPresentation.swift,
 * PickyArtifactReporter.swift and PickyDiffPreview.swift. Which links earn which service badge is the room's `artifact-links.ts`.
 */
import type { PickyAgentSession, PickyArtifact, PickyToolActivity } from "@src/protocol";
import { artifactTitle } from "../../room/policy/artifact-links";
import { homeRelative, isWindowsPlace, normalizedPath, openablePath, parentFolder, type PathPlace } from "./paths";

/** Newest first; files saved at the same time by id. Links and reports are the conversation tray's. */
export function fileArtifacts(artifacts: readonly PickyArtifact[]): PickyArtifact[] {
  return artifacts.filter((artifact) => artifact.kind === "file").sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || (a.id < b.id ? -1 : 1));
}

export function unseenFiles(artifacts: readonly PickyArtifact[], lastSeenAt: string | undefined): number {
  const files = fileArtifacts(artifacts);
  return lastSeenAt === undefined ? files.length : files.filter((file) => Date.parse(file.updatedAt) > Date.parse(lastSeenAt)).length;
}

export const latestFileAt = (artifacts: readonly PickyArtifact[]): string | undefined => fileArtifacts(artifacts)[0]?.updatedAt;

/** `missing`: the page looked and the file is gone. `unavailable`: there is no path to look at. */
export type FileAvailability = "available" | "missing" | "unavailable";

export interface FileRow { id: string; title: string; folder: string; path?: string; availability: FileAvailability }

export function fileRow(artifact: PickyArtifact, place: PathPlace, exists: (path: string) => boolean): FileRow {
  const path = artifact.path?.trim() ? openablePath(artifact.path.trim(), place) : undefined;
  return {
    id: artifact.id, title: artifactTitle(artifact), folder: path === undefined ? "" : homeRelative(parentFolder(path, place), place),
    ...(path === undefined ? {} : { path }), availability: path === undefined ? "unavailable" : exists(path) ? "available" : "missing",
  };
}

/** Which artifact files Picky opens itself: only those in its own support folder (`PickyArtifactPathValidator`). */
export function isInSupportFolder(path: string, supportFolder: string): boolean {
  const place = { home: supportFolder };
  const own = (value: string): string => (isWindowsPlace(place) ? `${normalizedPath(value, place).toLowerCase()}\\` : `${normalizedPath(value, place)}/`);
  return own(path).startsWith(own(supportFolder));
}

/* Tools ----------------------------------------------------------------------------------------------------------------------- */

/** Older records say `started` and `error`. */
export const isToolActive = (tool: { status: string }): boolean => tool.status === "started" || tool.status === "running";
export const didToolFail = (tool: { status: string }): boolean => tool.status === "failed" || tool.status === "error";

export function toolRisk(tool: Pick<PickyToolActivity, "name">): "normal" | "elevated" | "external" {
  const name = tool.name.toLowerCase();
  if (["bash", "shell", "edit", "write"].some((part) => name.includes(part))) return "elevated";
  return ["mcp", "db", "slack", "external"].some((part) => name.includes(part)) ? "external" : "normal";
}

/* A session's report as text (`PickyArtifactReportBuilder`). The Mac writes it in English. --------------------------------------- */

export function sessionReport(session: Pick<PickyAgentSession, "title" | "status" | "cwd" | "finalAnswer" | "lastSummary" | "tools" | "artifacts" | "logs">): string {
  const lines = [`# ${session.title}`, "", `Status: \`${session.status}\``, ""];
  const section = (heading: string, items: readonly string[]): void => { if (items.length > 0) lines.push(`## ${heading}`, ...items, ""); };
  if (session.cwd !== undefined) lines.push(`CWD: \`${session.cwd}\``, "");
  const answer = session.finalAnswer ?? session.lastSummary;
  section("Final answer", answer ? [answer] : []);
  const counts = new Map<string, number>();
  for (const tool of session.tools) counts.set(tool.name, (counts.get(tool.name) ?? 0) + 1);
  section("Tool summary", [...counts].map(([name, count]) => `- \`${name}\`: ${count}`));
  section("Artifacts", session.artifacts.map((artifact) => (artifact.url ? `- [${artifact.title}](${artifact.url})` : artifact.path ? `- ${artifact.title}: \`${artifact.path}\`` : `- ${artifact.title}`)));
  section("Pull requests", pullRequestUrls([session.finalAnswer, session.lastSummary, session.logs.join("\n")].filter((part) => part !== undefined).join("\n")).map((url) => `- ${url}`));
  return lines.join("\n");
}

export const pullRequestUrls = (text: string): string[] => [...new Set(text.match(/https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[0-9]+/g) ?? [])];

/* A diff cut per file (`PickyDiffPreviewBuilder`) ------------------------------------------------------------------------------- */

export function diffPreview(diff: string, charactersPerFile = 12_000): { path: string; text: string; isTruncated: boolean }[] {
  const files: { path: string; lines: string[] }[] = [];
  for (const line of diff.split("\n")) {
    const header = line.startsWith("diff --git ") ? line.split(" ").filter(Boolean)[3] : undefined;
    if (line.startsWith("diff --git ")) files.push({ path: header?.replace(/^b\//, "") ?? "unified.diff", lines: [line] });
    else if (files.length === 0) files.push({ path: "unified.diff", lines: [line] });
    else files.at(-1)!.lines.push(line);
  }
  return files.map(({ path, lines }) => {
    const text = lines.join("\n");
    return text.length <= charactersPerFile ? { path, text, isTruncated: false } : { path, text: `${text.slice(0, charactersPerFile)}\n[diff truncated by Picky]`, isTruncated: true };
  });
}
