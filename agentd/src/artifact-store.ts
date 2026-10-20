import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { PickyAgentSession, PickyArtifact } from "./protocol.js";

export function safeRelativeName(name: string): string {
  if (!name || name.includes("\0") || name.includes("/") || name.includes("\\") || name !== basename(name) || name === "." || name === "..") {
    throw new Error(`Unsafe artifact path: ${name}`);
  }
  return name;
}

export function extractGithubPullRequestUrls(text: string): string[] {
  return extractSessionLinks(text).filter((link) => link.kind === "github" && /\/pull\/[0-9]+\/?(?:$|[?#])/.test(link.url)).map((link) => link.url);
}

export function githubPullRequestTitle(url: string): string {
  const number = githubIssueOrPullRequestNumber(url);
  return number ? `#${number}` : "GitHub";
}

type SessionLinkKind = "github" | "slack" | "notion" | "jira" | "sentry" | "linear" | "figma" | "googleDocs" | "googleSheets" | "googleSlides" | "googleDrive" | "link";

interface ExtractedSessionLink {
  kind: SessionLinkKind;
  title: string;
  url: string;
}

type ClassifiedSessionLinkKind = Exclude<SessionLinkKind, "link">;

interface SessionLinkClassifier {
  kind: ClassifiedSessionLinkKind;
  matches: (url: string, parsed: URL, host: string) => boolean;
}

const SESSION_LINK_CLASSIFIERS: readonly SessionLinkClassifier[] = [
  { kind: "github", matches: (_url, parsed, host) => host === "github.com" && /\/[^/]+\/[^/]+\/(?:pull|issues)\/[0-9]+\/?$/.test(parsed.pathname) },
  { kind: "slack", matches: (_url, parsed, host) => host.endsWith(".slack.com") && /\/archives\/[A-Z0-9]+\/p[0-9]+$/.test(parsed.pathname) },
  { kind: "notion", matches: (_url, _parsed, host) => ["notion.so", "www.notion.so", "app.notion.com"].includes(host) },
  { kind: "jira", matches: (url, _parsed, host) => host.endsWith(".atlassian.net") && Boolean(jiraIssueKey(url)) },
  { kind: "sentry", matches: (_url, parsed, host) => host.endsWith(".sentry.io") && /\/issues\/[0-9]+\/?$/.test(parsed.pathname) },
  { kind: "linear", matches: (url, _parsed, host) => host === "linear.app" && Boolean(linearIssueKey(url)) },
  { kind: "figma", matches: (_url, parsed, host) => (host === "figma.com" || host.endsWith(".figma.com")) && /^\/(file|design|proto|board)\/[A-Za-z0-9_-]+(?:\/|$)/.test(parsed.pathname) },
  { kind: "googleDocs", matches: (_url, parsed, host) => host === "docs.google.com" && /^\/document\/d\/[^/]+/.test(parsed.pathname) },
  { kind: "googleSheets", matches: (_url, parsed, host) => host === "docs.google.com" && /^\/spreadsheets\/d\/[^/]+/.test(parsed.pathname) },
  { kind: "googleSlides", matches: (_url, parsed, host) => host === "docs.google.com" && /^\/presentation\/d\/[^/]+/.test(parsed.pathname) },
  { kind: "googleDrive", matches: (_url, parsed, host) => host === "drive.google.com" && (/^\/file\/d\/[^/]+/.test(parsed.pathname) || /^\/drive\//.test(parsed.pathname)) },
];

export function extractSessionLinks(text: string): ExtractedSessionLink[] {
  const links: ExtractedSessionLink[] = [];
  const seen = new Set<string>();
  for (const rawUrl of extractRawLinkCandidates(text)) {
    const candidate = normalizeLinkUrl(rawUrl);
    if (!candidate) continue;
    const kind = sessionLinkKind(candidate);
    if (!kind) continue;
    const url = canonicalSessionLinkUrl(candidate, kind);
    if (seen.has(url)) continue;
    seen.add(url);
    links.push({ kind, title: sessionLinkTitle(kind, url), url });
  }
  return links;
}

function extractRawLinkCandidates(text: string): string[] {
  const candidates: string[] = [];
  const regex = /https?:(?:\/\/|\\\/\\\/)/gi;
  for (const match of text.matchAll(regex)) {
    let rawUrl = "";
    let openParens = 0;
    for (let index = match.index; index < text.length; index += 1) {
      const char = text[index]!;
      const next = text[index + 1];
      if (char === "\\" && next === "/") {
        rawUrl += "/";
        index += 1;
        continue;
      }
      if (char === "\\" && next === "n") break;
      if (isLinkDelimiter(char, next, match.index, text)) break;
      // An unbalanced closing paren belongs to the surrounding prose, as in
      // `가이드(https://example.com/a)에서`, wherever it appears. Balanced pairs such
      // as https://en.wikipedia.org/wiki/Foo_(bar) stay inside the URL.
      if (char === "(") openParens += 1;
      if (char === ")") {
        if (openParens === 0) break;
        openParens -= 1;
      }
      rawUrl += char;
    }
    candidates.push(trimAttachedCjkSuffix(rawUrl));
  }
  return candidates;
}

function isLinkDelimiter(char: string, next: string | undefined, urlStart: number, text: string): boolean {
  // Full-width and ideographic punctuation (、。「」，！) never appears unencoded in a URL.
  if (/[\s<>"{}|\\^[\]\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/.test(char)) return true;

  // A backtick ends a URL when it closes a code span opened right before the
  // URL, or when prose follows it, as in `npm i https://example.com/`로. A
  // backtick between ASCII path characters, such as foo`bar, stays in the URL.
  if (char === "`") return text[urlStart - 1] === char || next === undefined || !/[A-Za-z0-9]/.test(next);

  // A closing quote ends a URL only when it pairs with a wrapper immediately
  // before the URL and is not followed by more path characters.
  if (char === "'" && text[urlStart - 1] === char) {
    return next === undefined || !/[A-Za-z0-9/]/.test(next);
  }
  return false;
}

const CJK_RUN = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/u;
const KOREAN_PARTICLES = new Set([
  "가", "이", "은", "는", "을", "를", "에", "의", "도", "만", "로", "와", "과", "랑", "상",
  "으로", "에서", "에는", "에도", "까지", "부터", "처럼", "보다", "이랑", "이고", "이며", "이나", "대로",
  "에서도", "에서는", "으로는", "입니다",
]);

// Korean and Japanese prose attaches particles directly to a word, so a URL
// followed by `에서` or `는` without a space swallows them. Legitimate CJK path
// text, as in /entry/다이소-보조배터리 or ?q=명동+맛집, keeps its characters.
function trimAttachedCjkSuffix(rawUrl: string): string {
  const suffix = rawUrl.match(CJK_RUN)?.[0];
  if (!suffix) return rawUrl;
  const head = rawUrl.slice(0, -suffix.length);
  // A CJK run glued to a pure-ASCII token, as in /oh-my-pi에 or /pull/5805는,
  // is prose. Tokens split at URL separators so 성수1호점 (CJK before the digit) stays.
  const token = head.split(/[/?#=&+_.~:;,!$@-]/).pop() ?? "";
  if (/[A-Za-z0-9]$/.test(head) && /^[\x21-\x7e]+$/.test(token)) return head;
  // A whole path segment that is only a particle, as in /docs/에서, is prose too.
  if (head.endsWith("/") && KOREAN_PARTICLES.has(suffix)) return head;
  return rawUrl;
}

export function extractSessionLinkArtifacts(text: string, updatedAt = new Date().toISOString()): PickyArtifact[] {
  return extractSessionLinks(text).map((link) => ({
    id: `link-${link.kind}-${hashUrl(link.url)}`,
    kind: link.kind,
    title: link.title,
    url: link.url,
    updatedAt,
  }));
}

function sessionLinkKind(url: string): SessionLinkKind | undefined {
  const parsed = safeUrl(url);
  const host = parsed?.hostname.toLowerCase();
  if (!parsed || !host) return undefined;
  return SESSION_LINK_CLASSIFIERS.find((classifier) => classifier.matches(url, parsed, host))?.kind ?? "link";
}

function sessionLinkTitle(kind: SessionLinkKind, url: string): string {
  if (kind === "github") return githubPullRequestTitle(url);
  if (kind === "jira") return jiraIssueKey(url) ?? "Jira";
  if (kind === "linear") return linearIssueKey(url) ?? "Linear";
  if (kind === "slack") return "Slack";
  if (kind === "notion") return "Notion";
  if (kind === "sentry") return "Sentry";
  if (kind === "figma") return "Figma";
  if (kind === "googleDocs") return "Docs";
  if (kind === "googleSheets") return "Sheets";
  if (kind === "googleSlides") return "Slides";
  if (kind === "googleDrive") return "Drive";
  return safeUrl(url)?.hostname || "Link";
}

function githubIssueOrPullRequestNumber(url: string): string | undefined {
  return url.match(/\/(?:pull|issues)\/([0-9]+)\/?(?:$|[?#])/)?.[1];
}

function jiraIssueKey(url: string): string | undefined {
  return url.match(/\/browse\/([A-Z][A-Z0-9]+-[0-9]+)(?:$|[?#])/)?.[1];
}

function linearIssueKey(url: string): string | undefined {
  return url.match(/\/issue\/([A-Z][A-Z0-9]+-[0-9]+)(?:\/|$|[?#])/)?.[1];
}

function normalizeLinkUrl(rawUrl: string): string | undefined {
  // Trailing punctuation follows GFM autolink rules, so markdown emphasis
  // wrappers such as `**https://example.com**` do not leak into the URL.
  // A trailing quote without a partner inside the URL closes a string literal,
  // as in 'app://https://example.com/cb?token=abc';. Paired quotes stay.
  let trimmed = rawUrl;
  for (let previous = ""; previous !== trimmed;) {
    previous = trimmed;
    trimmed = trimmed.replace(/(?:&quot;|&#34;|&apos;|&#39;)+$/g, "");
    // Truncated or placeholder URLs, as in https://example.com/docs/managing-acc…
    // or https://example.com/... and ?id=...&, do not point at the page the text
    // meant. Range syntax such as /compare/v1.0...v1.1 is a real path.
    if (trimmed.includes("\u2026") || /[/?&=#]\.\.\.|\.\.\.[/?&=#]/.test(trimmed)) return undefined;
    trimmed = trimmed.replace(/[.,;:!?*~_]+$/g, "");
    if (trimmed.endsWith("'") && countCharacter(trimmed, "'") % 2 === 1) trimmed = trimmed.slice(0, -1);
  }
  const parsed = safeUrl(trimmed);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return undefined;
  if (!hasPlausibleHost(parsed) || isLocalAddress(parsed)) return undefined;
  return parsed.toString();
}

// Local dev servers and LAN addresses are only reachable from the machine or
// network where the session ran, so they are not durable session links.
function isLocalAddress(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host.startsWith("[")) return /^\[(?:::1?|f[cd][0-9a-f]*:|fe[89ab][0-9a-f]*:)/.test(host);
  const octets = host.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet))) return false;
  const [a, b] = octets as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// Prose placeholders such as `https://...?d=32` parse as valid URLs whose host
// is not a real domain, so they must not reach the artifact dock.
function hasPlausibleHost(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (!host) return false;
  if (host.startsWith("[")) return true;
  if (/^[0-9]+(?:\.[0-9]+)*$/.test(host)) return true;
  if (host === "localhost") return true;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) return false;
  return /^(?:xn--[a-z0-9-]+|[a-z]{2,})$/.test(labels[labels.length - 1]!);
}

function canonicalSessionLinkUrl(url: string, kind: SessionLinkKind): string {
  if (kind === "link") return url;
  const parsed = new URL(url);
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

function countCharacter(value: string, character: string): number {
  return [...value].filter((valueCharacter) => valueCharacter === character).length;
}

function safeUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function hashUrl(url: string): string {
  return createHash("sha1").update(url).digest("hex").slice(0, 12);
}

export function extractChangedFilesFromExplicitText(text: string): PickyAgentSession["changedFiles"] {
  const files: PickyAgentSession["changedFiles"] = [];
  const regex = /(?:^|\n)(?:follow-up:\s*)?Changed file:\s*([AMDR?]+)\s+([^\s]+)(?:\s+-\s+([^\n]+))?/gim;
  for (const match of text.matchAll(regex)) files.push({ status: match[1]!, path: match[2]!, summary: match[3] });
  return files;
}


