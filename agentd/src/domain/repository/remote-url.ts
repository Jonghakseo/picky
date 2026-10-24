// Turns an `origin` remote URL into the web URLs the git chip links to, as the
// Mac did until step 3a-3c deleted that code (Picky/Sessions/PickyGitRepositoryStatus.swift
// `convertRemoteURLToWeb`, `remoteRepositoryName`, `makeBranchWebURL`). URLs are
// kept as the text the chip shows (`absoluteString`), never normalized.

/** A string `URL(string:)` would accept for these schemes: well formed, no spaces or control characters. */
function acceptedUrl(text: string): string | undefined {
  if (text === "" || /[\s\u0000-\u001f\u007f]/.test(text)) return undefined;
  try {
    new URL(text);
  } catch {
    return undefined;
  }
  return text;
}

/**
 * The https web address of a remote: `git@host:path`, `ssh://`, `git://`,
 * `http(s)://`. Returns undefined for anything else (a local path, `file://`).
 */
export function convertRemoteUrlToWeb(raw: string): string | undefined {
  let value = raw;
  if (value.endsWith("/")) value = value.slice(0, -1);
  if (value.toLowerCase().endsWith(".git")) value = value.slice(0, -4);

  // SSH form: user@host:user/repo. A port (`host:2222/...`) is not this form:
  // the path has to start with a letter, `_` or `~`.
  const atIndex = value.indexOf("@");
  if (atIndex >= 0 && value.includes(":") && atIndex > 0) {
    const hostAndPath = value.slice(atIndex + 1);
    const colonIndex = hostAndPath.indexOf(":");
    if (colonIndex >= 0) {
      const host = hostAndPath.slice(0, colonIndex);
      const path = hostAndPath.slice(colonIndex + 1);
      if (/^[\p{L}_~]/u.test(path)) return acceptedUrl(`https://${host}/${path}`);
    }
  }

  // ssh://git@host/path
  if (value.toLowerCase().startsWith("ssh://")) {
    const stripped = value.slice("ssh://".length);
    return acceptedUrl(`https://${afterFirstAt(stripped)}`);
  }

  // https://, http://, git://
  const url = acceptedUrl(value);
  if (url !== undefined) {
    const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(url)?.[1]?.toLowerCase();
    if (scheme === "https" || scheme === "http") return url;
    if (scheme === "git") return acceptedUrl(`https://${value.slice("git://".length)}`);
  }
  return undefined;
}

/** `user@host/path` to `host/path`; text without an `@` stays as it is. */
function afterFirstAt(text: string): string {
  const at = text.indexOf("@");
  if (at < 0) return text;
  // Swift drops an empty piece on either side of the split before taking the last one.
  const pieces = [text.slice(0, at), text.slice(at + 1)].filter((piece) => piece !== "");
  return pieces[pieces.length - 1] ?? text;
}

/**
 * The last path component of the web URL without its extension, or undefined
 * when it is empty. The extension rule is the Mac's: `repo.js` becomes `repo`.
 */
export function repositoryNameFromWebUrl(webUrl: string): string | undefined {
  let pathname: string;
  try {
    pathname = new URL(webUrl).pathname;
  } catch {
    return undefined;
  }
  const segments = pathname.split("/").filter((segment) => segment !== "");
  let last = segments[segments.length - 1] ?? "";
  try {
    last = decodeURIComponent(last);
  } catch {
    // keep the encoded text
  }
  const dot = last.lastIndexOf(".");
  const name = (dot > 0 && dot < last.length - 1 ? last.slice(0, dot) : last).trim();
  return name === "" ? undefined : name;
}

/**
 * The last path segment of an origin that cannot become a web URL (a local path, an unusual host),
 * without a trailing slash or `.git`: `/srv/git/picky.git` and `host:picky.git` are both `picky`.
 * Undefined when nothing is left. The extension rule of `repositoryNameFromWebUrl` does not apply:
 * only `.git` is cut, the way the daemon's old summary named it.
 */
export function repositoryNameFromRemoteUrl(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
  const name = trimmed.split(/[/:]/).pop()?.trim();
  return name === undefined || name === "" ? undefined : name;
}

// Characters Foundation leaves alone in a URL path.
const PATH_SAFE_ESCAPES: ReadonlyArray<readonly [string, string]> = [
  ["%24", "$"],
  ["%26", "&"],
  ["%2B", "+"],
  ["%2C", ","],
  ["%3B", ";"],
  ["%3D", "="],
  ["%3A", ":"],
  ["%40", "@"],
];

function encodePathComponent(component: string): string {
  let encoded = encodeURIComponent(component);
  for (const [escape, character] of PATH_SAFE_ESCAPES) encoded = encoded.split(escape).join(character);
  return encoded;
}

/** `<remote web URL>/tree/<branch>`; a branch name with slashes keeps them as path separators. */
export function branchWebUrl(remoteWebUrl: string, branchName: string): string | undefined {
  const branch = branchName.trim();
  if (branch === "") return undefined;
  const base = remoteWebUrl.replace(/\/+$/, "");
  return `${base}/tree/${branch.split("/").map(encodePathComponent).join("/")}`;
}
