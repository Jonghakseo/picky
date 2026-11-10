/**
 * Which artifacts are links, and how the work panel words them.
 *
 * Swift sources: `PickyArtifact.linkBadgeKind` in `Picky/HUD/Artifacts/PickyArtifactPresentation.swift` and
 * `PickyArtifactTrayPresentation` in `Picky/HUD/Conversation/PickyArtifactTrayPresentation.swift`. The HUD draws each kind with a
 * brand logo or a favicon; the phone ships no logos and shows the brand's name as text instead.
 */
import type { PickyArtifact } from "../../../../src/protocol";

export type LinkBadgeKind =
  | "github"
  | "slack"
  | "notion"
  | "jira"
  | "sentry"
  | "linear"
  | "figma"
  | "googleDocs"
  | "googleSheets"
  | "googleSlides"
  | "googleDrive"
  | "generic";

/** Brand names are the same in every language, so they are not catalog strings. */
export const LINK_BADGE_NAMES: Record<Exclude<LinkBadgeKind, "generic">, string> = {
  github: "GitHub",
  slack: "Slack",
  notion: "Notion",
  jira: "Jira",
  sentry: "Sentry",
  linear: "Linear",
  figma: "Figma",
  googleDocs: "Google Docs",
  googleSheets: "Google Sheets",
  googleSlides: "Google Slides",
  googleDrive: "Google Drive",
};

type ArtifactFields = Pick<PickyArtifact, "kind" | "title" | "url" | "path">;

function parseUrl(value: string | undefined): URL | undefined {
  if (!value) return undefined;
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/** Foundation's `pathComponents` without the leading "/": every non-empty path segment. */
function segments(url: URL): string[] {
  return url.pathname.split("/").filter((segment) => segment !== "");
}

function isWeb(url: URL): boolean {
  return url.protocol === "http:" || url.protocol === "https:";
}

/** The number after `pull` or `issues` in a GitHub path, as the HUD's `githubIssueOrPullRequestNumber`. */
function githubNumber(url: URL): string | undefined {
  const parts = segments(url);
  const marker = parts.findIndex((part) => part === "pull" || part === "issues");
  if (marker < 0) return undefined;
  const number = parts[marker + 1];
  return number !== undefined && /^[0-9]+$/.test(number) ? number : undefined;
}

function issueKey(url: URL, marker: string): string | undefined {
  const parts = segments(url);
  const index = parts.indexOf(marker);
  const key = index < 0 ? undefined : parts[index + 1];
  return key !== undefined && /^[A-Z][A-Z0-9]+-[0-9]+$/.test(key) ? key : undefined;
}

const KIND_BY_ARTIFACT_KIND: Readonly<Record<string, LinkBadgeKind>> = {
  github: "github",
  pr: "github",
  slack: "slack",
  notion: "notion",
  jira: "jira",
  sentry: "sentry",
  linear: "linear",
  figma: "figma",
  googleDocs: "googleDocs",
  googleSheets: "googleSheets",
  googleSlides: "googleSlides",
  googleDrive: "googleDrive",
};

/**
 * What kind of link badge an artifact earns, or `null` when it is not a link. An artifact's own kind wins; otherwise the
 * address decides, and any other http(s) address is `generic`.
 */
export function linkBadgeKind(artifact: ArtifactFields): LinkBadgeKind | null {
  const named = KIND_BY_ARTIFACT_KIND[artifact.kind];
  if (named) return named;
  const url = parseUrl(artifact.url);
  if (artifact.kind === "link" && url && isWeb(url)) return "generic";
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  const parts = segments(url);
  if (host === "github.com" && githubNumber(url) !== undefined) return "github";
  if (host.endsWith(".slack.com") && parts.includes("archives")) return "slack";
  if (["notion.so", "www.notion.so", "app.notion.com"].includes(host)) return "notion";
  if (host.endsWith(".atlassian.net") && issueKey(url, "browse") !== undefined) return "jira";
  if (host.endsWith(".sentry.io") && parts.includes("issues")) return "sentry";
  if (host === "linear.app" && issueKey(url, "issue") !== undefined) return "linear";
  if ((host === "figma.com" || host.endsWith(".figma.com")) && ["file", "design", "proto", "board"].includes(parts[0] ?? "")) return "figma";
  if (host === "docs.google.com" && parts.includes("document")) return "googleDocs";
  if (host === "docs.google.com" && parts.includes("spreadsheets")) return "googleSheets";
  if (host === "docs.google.com" && parts.includes("presentation")) return "googleSlides";
  if (host === "drive.google.com" && (parts.includes("file") || parts.includes("drive"))) return "googleDrive";
  return isWeb(url) ? "generic" : null;
}

/** The reference that tells two links of one brand apart: `#123` for GitHub, `PICKY-12` for Jira and Linear. */
export function linkBadgeReference(artifact: ArtifactFields, kind: LinkBadgeKind): string | undefined {
  const url = parseUrl(artifact.url);
  if (!url) return undefined;
  switch (kind) {
    case "github": {
      const number = githubNumber(url);
      return number === undefined ? undefined : `#${number}`;
    }
    case "jira":
      return issueKey(url, "browse");
    case "linear":
      return issueKey(url, "issue");
    default:
      return undefined;
  }
}

/** The badge's text: the brand (the host for a plain link) and the reference when the address carries one. */
export function linkBadgeLabel(artifact: ArtifactFields, kind: LinkBadgeKind): string {
  const name = kind === "generic" ? (parseUrl(artifact.url)?.hostname.toLowerCase().replace(/^www\./, "") ?? "") : LINK_BADGE_NAMES[kind];
  const reference = linkBadgeReference(artifact, kind);
  return [name, reference].filter((part): part is string => Boolean(part)).join(" ");
}

/** File artifacts have the Files list; link and report artifacts are the HUD tray's (`PickyArtifactTrayPresentation.trayArtifacts`). */
export function isFileArtifact(artifact: Pick<PickyArtifact, "kind">): boolean {
  return artifact.kind === "file";
}

export function splitArtifacts<T extends Pick<PickyArtifact, "kind">>(artifacts: readonly T[]): { files: T[]; links: T[] } {
  return {
    files: artifacts.filter((artifact) => isFileArtifact(artifact)),
    links: artifacts.filter((artifact) => !isFileArtifact(artifact)),
  };
}

export function artifactTitle(artifact: Pick<PickyArtifact, "kind" | "title">): string {
  const title = artifact.title.trim();
  return title === "" ? artifact.kind : title;
}

/** An address without its scheme for http(s), as the tray shows it; anything else as written. */
export function displayUrl(value: string): string {
  const url = parseUrl(value);
  if (!url || !isWeb(url)) return value;
  const separator = value.indexOf("://");
  return separator < 0 ? value : value.slice(separator + 3);
}

/** The row's second line: the address, else the path, else the kind. */
export function artifactSubtitle(artifact: ArtifactFields): string {
  if (artifact.url) return displayUrl(artifact.url);
  return artifact.path ?? artifact.kind;
}

/** What the row's copy button copies: the address, else the path. */
export function artifactCopyValue(artifact: Pick<PickyArtifact, "url" | "path">): string | undefined {
  return artifact.url ?? artifact.path;
}

export type ArtifactAction =
  | { kind: "url"; url: string }
  | { kind: "path"; path: string }
  | { kind: "none" };

/**
 * What tapping a row does. A link opens its address (an address is preferred to a path, as in the tray); a file opens the
 * preview. The phone opens only http(s) addresses outside the app; any other scheme has nothing to open and stays copyable.
 */
export function artifactAction(artifact: Pick<PickyArtifact, "kind" | "url" | "path">): ArtifactAction {
  const url = parseUrl(artifact.url);
  if (!isFileArtifact(artifact) && url && isWeb(url) && artifact.url) return { kind: "url", url: artifact.url };
  if (artifact.path) return { kind: "path", path: artifact.path };
  if (url && isWeb(url) && artifact.url) return { kind: "url", url: artifact.url };
  return { kind: "none" };
}
