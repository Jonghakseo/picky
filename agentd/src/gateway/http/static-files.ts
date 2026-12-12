/**
 * Static serving of the built PWA with an SPA fallback
 * (docs/remote-pwa-implementation.md 2.2).
 *
 * `/room/<id>`, `/pair` and `/settings` are client routes, so any unknown
 * non-API path returns `index.html`. Hashed assets are immutable; the shell,
 * the service worker and the manifest must revalidate or an update would never
 * reach a phone that already installed the app. They carry an `ETag`, so that
 * revalidation is a 304 when nothing changed.
 *
 * A production build writes `.br` and `.gz` copies beside each text file
 * (`web/build.mjs`); the one the browser accepts goes out with `Vary:
 * Accept-Encoding`, because a phone's tunnel (Tailscale Serve) does not
 * compress for it. Files are read once per version (size and modification
 * time) and kept in memory: the bundle is about 1 MB with its copies.
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import { appShellCsp, matchesIfNoneMatch, sendBytes, sendMissingWebBundle, sendNotModified, writeHead } from "./responses.js";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

/** Above this the cache stops taking files; they are still served, read from disk each time. */
const MAX_CACHED_BYTES = 32 * 1024 * 1024;

export function contentTypeFor(path: string): string {
  return CONTENT_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/** Hashed asset names change on every build, so they can be cached forever. */
export function cacheControlFor(relativePath: string): string {
  if (relativePath.startsWith("assets/") && /-[0-9a-f]{8,}\./.test(relativePath)) {
    return "public, max-age=31536000, immutable";
  }
  return "no-cache";
}

/** Keeps `..` and absolute paths inside the web root. */
export function resolveWithinRoot(root: string, requestPath: string): string | undefined {
  const decoded = safeDecode(requestPath);
  if (decoded === undefined || decoded.includes("\0")) return undefined;
  const relative = normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, "").replace(/^[/\\]+/, "");
  const resolved = resolve(join(root, relative));
  const rootWithSeparator = resolve(root) + sep;
  return resolved === resolve(root) || resolved.startsWith(rootWithSeparator) ? resolved : undefined;
}

function safeDecode(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

export type ContentCoding = "br" | "gzip";

/**
 * The coding to send: Brotli when accepted, then gzip, else none. A coding with `q=0` is refused; `*` accepts both.
 * Preferences between accepted codings are ignored: Brotli is always the smaller.
 */
export function chooseContentCoding(acceptEncoding: string | string[] | undefined, available: ReadonlySet<ContentCoding>): ContentCoding | undefined {
  const header = Array.isArray(acceptEncoding) ? acceptEncoding.join(",") : acceptEncoding ?? "";
  const accepted = new Map<string, number>();
  for (const part of header.split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (!name) continue;
    const q = params.map((param) => param.trim()).find((param) => param.startsWith("q="));
    accepted.set(name, q ? Number(q.slice(2)) || 0 : 1);
  }
  const accepts = (coding: ContentCoding) => (accepted.has(coding) ? accepted.get(coding)! : accepted.get("*") ?? 0) > 0;
  if (available.has("br") && accepts("br")) return "br";
  if (available.has("gzip") && accepts("gzip")) return "gzip";
  return undefined;
}

interface Representation {
  body: Buffer;
  etag: string;
}

interface CachedFile {
  size: number;
  mtimeMs: number;
  identity: Representation;
  encoded: Partial<Record<ContentCoding, Representation>>;
}

const CODING_SUFFIX: Record<ContentCoding, string> = { br: ".br", gzip: ".gz" };

export class StaticSite {
  private readonly files = new Map<string, CachedFile>();
  private cachedBytes = 0;

  constructor(private readonly webRoot: string) {}

  async serve(response: ServerResponse, requestPath: string, host: string, method: string, requestHeaders: IncomingHttpHeaders = {}): Promise<void> {
    const indexPath = join(this.webRoot, "index.html");
    const indexStat = await stat(indexPath).catch(() => undefined);
    if (!indexStat?.isFile()) {
      sendMissingWebBundle(response);
      return;
    }

    const direct = requestPath === "/" ? undefined : resolveWithinRoot(this.webRoot, requestPath);
    // The copies are served by negotiation, never by name.
    const directStat = direct && !/\.(br|gz)$/.test(direct) ? await stat(direct).catch(() => undefined) : undefined;
    const filePath = directStat?.isFile() ? direct! : indexPath;
    const fileStat = filePath === indexPath ? indexStat : directStat!;
    const relative = filePath === indexPath ? "index.html" : filePath.slice(resolve(this.webRoot).length + 1);
    const isShell = relative === "index.html";

    const file = await this.load(filePath, fileStat.size, fileStat.mtimeMs);
    const codings = new Set(Object.keys(file.encoded) as ContentCoding[]);
    const coding = chooseContentCoding(requestHeaders["accept-encoding"], codings);
    const chosen = coding ? file.encoded[coding]! : file.identity;

    const headers: Record<string, string> = {
      "Cache-Control": cacheControlFor(relative),
      ETag: chosen.etag,
      ...(codings.size > 0 ? { Vary: "Accept-Encoding" } : {}),
      ...(isShell ? { "Content-Security-Policy": appShellCsp(host) } : {}),
      // The service worker must be allowed to control the whole origin.
      ...(relative === "sw.js" ? { "Service-Worker-Allowed": "/" } : {}),
    };

    if (matchesIfNoneMatch(requestHeaders["if-none-match"], chosen.etag)) {
      sendNotModified(response, headers);
      return;
    }
    const contentHeaders = { ...headers, ...(coding ? { "Content-Encoding": coding } : {}) };
    if (method === "HEAD") {
      writeHead(response, 200, { "Content-Type": contentTypeFor(filePath), "Content-Length": chosen.body.byteLength, ...contentHeaders });
      response.end();
      return;
    }
    sendBytes(response, 200, chosen.body, contentTypeFor(filePath), contentHeaders);
  }

  /** The file and its compressed copies, from memory while its size and modification time stay the same. */
  private async load(path: string, size: number, mtimeMs: number): Promise<CachedFile> {
    const held = this.files.get(path);
    if (held && held.size === size && held.mtimeMs === mtimeMs) return held;

    const body = await readFile(path);
    const tag = createHash("sha256").update(body).digest("base64url").slice(0, 22);
    const file: CachedFile = { size, mtimeMs, identity: { body, etag: `"${tag}"` }, encoded: {} };
    for (const coding of ["br", "gzip"] as const) {
      const copyPath = `${path}${CODING_SUFFIX[coding]}`;
      const copyStat = await stat(copyPath).catch(() => undefined);
      // A copy older than its file was left by another build and holds other bytes.
      if (!copyStat?.isFile() || copyStat.mtimeMs < mtimeMs) continue;
      const copy = await readFile(copyPath).catch(() => undefined);
      if (copy) file.encoded[coding] = { body: copy, etag: `"${tag}-${coding}"` };
    }

    if (held) this.cachedBytes -= bytesOf(held);
    this.files.delete(path);
    if (this.cachedBytes + bytesOf(file) <= MAX_CACHED_BYTES) {
      this.files.set(path, file);
      this.cachedBytes += bytesOf(file);
    }
    return file;
  }
}

function bytesOf(file: CachedFile): number {
  return file.identity.body.byteLength + (file.encoded.br?.body.byteLength ?? 0) + (file.encoded.gzip?.body.byteLength ?? 0);
}
