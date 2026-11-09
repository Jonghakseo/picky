/**
 * Which PWA build the gateway serves, for `welcome.webBuildId`.
 *
 * `agentd/web/build.mjs` writes `<meta name="picky-build" content="<id>">` into
 * `index.html`, hashed from the files the browser loads. A phone whose own
 * document carries another id is running an older bundle and reloads itself
 * when that loses nothing (`agentd/web/src/app/app-update.ts`).
 *
 * Read on each connection and cached by the file's mtime, so a dev rebuild
 * (`build.mjs --watch`) is picked up without restarting the gateway.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const BUILD_META = /<meta\s+name="picky-build"\s+content="([0-9A-Za-z_-]{1,64})"/;

export class WebBundleInfo {
  private cached?: { mtimeMs: number; buildId: string | undefined };

  constructor(private readonly webRoot: string) {}

  /** Undefined when there is no bundle, or a bundle built before the meta existed. */
  buildId(): string | undefined {
    const indexPath = join(this.webRoot, "index.html");
    let mtimeMs: number;
    try {
      mtimeMs = statSync(indexPath).mtimeMs;
    } catch {
      this.cached = undefined;
      return undefined;
    }
    if (this.cached?.mtimeMs === mtimeMs) return this.cached.buildId;
    let buildId: string | undefined;
    try {
      buildId = BUILD_META.exec(readFileSync(indexPath, "utf8"))?.[1];
    } catch {
      buildId = undefined;
    }
    this.cached = { mtimeMs, buildId };
    return buildId;
  }
}
