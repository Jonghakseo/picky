import { readFileSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname } from "node:path";
import { logAgentd } from "../local-log.js";

/**
 * Announces every change to Pi's global `mcp.json`, whoever made it: the Hub, `picky mcp-add`,
 * the agent editing the file, an editor, or `pi mcp add`. Pi reads the file only when a session
 * starts, so without this a server added outside the Hub stayed invisible to running sessions and
 * to the Hub list until something else reloaded them.
 *
 * The listener runs once per distinct file content. Writes this daemon makes itself call `check()`
 * right after writing, so they are announced without depending on the file system watcher; the
 * watcher event that follows finds the same content and stays silent. The directory is watched
 * rather than the file so atomic saves (write a temp file, rename it over) and a file created
 * later are both seen.
 *
 * The file is also reread on an interval, because on macOS the watcher loses changes. Node watches a directory through
 * FSEvents: `fs.watch` returns before its stream runs, and Node restarts that one stream whenever any directory watcher in
 * the process opens or closes. A change around either moment can go unreported, not just late.
 */
export interface McpConfigWatcherOptions {
  configPath: () => string;
  onChange: () => void;
  debounceMs?: number;
  /** How often the file is reread for a change the directory watcher lost. */
  recheckMs?: number;
  /** Test seam; defaults to `fs.watch` on the directory. Returns a closer. */
  watchDirectory?: (directory: string, listener: (filename: string | null) => void) => () => void;
  /** Test seam; returns undefined when the file does not exist or cannot be read. */
  readContent?: (path: string) => string | undefined;
}

export class McpConfigWatcher {
  private lastContent: string | undefined;
  private closeWatcher?: () => void;
  private debounceTimer?: NodeJS.Timeout;
  private recheckTimer?: NodeJS.Timeout;
  private started = false;

  constructor(private readonly options: McpConfigWatcherOptions) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    const path = this.options.configPath();
    this.lastContent = this.read(path);
    const name = basename(path);
    try {
      this.closeWatcher = (this.options.watchDirectory ?? nodeWatchDirectory)(dirname(path), (filename) => {
        // Some platforms omit the name; treat that as a possible change and let the content decide.
        if (filename !== null && filename !== name) return;
        this.scheduleCheck();
      });
    } catch (error) {
      // Hub and `picky mcp-add` writes still announce themselves through `check()`; the recheck finds the rest.
      logAgentd("mcp config watch unavailable", { error: error instanceof Error ? error.message : String(error) });
    }
    this.recheckTimer = setInterval(() => this.recheck(), this.options.recheckMs ?? 5_000);
    this.recheckTimer.unref?.();
  }

  stop(): void {
    this.started = false;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = undefined;
    if (this.recheckTimer) clearInterval(this.recheckTimer);
    this.recheckTimer = undefined;
    this.closeWatcher?.();
    this.closeWatcher = undefined;
  }

  /** Compares the file with the last content seen and announces a difference. Returns whether it changed. */
  check(): boolean {
    if (!this.started) return false;
    const content = this.read(this.options.configPath());
    if (content === this.lastContent) return false;
    this.lastContent = content;
    logAgentd("mcp config changed", { present: content === undefined ? 0 : 1 });
    this.options.onChange();
    return true;
  }

  /** Goes through the debounce like a watcher event, so a file caught halfway through a write is not announced. */
  private recheck(): void {
    if (this.debounceTimer || this.read(this.options.configPath()) === this.lastContent) return;
    this.scheduleCheck();
  }

  private scheduleCheck(): void {
    if (!this.started) return;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      this.check();
    }, this.options.debounceMs ?? 250);
    this.debounceTimer.unref?.();
  }

  private read(path: string): string | undefined {
    return (this.options.readContent ?? readOptionalFile)(path);
  }
}

function readOptionalFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function nodeWatchDirectory(directory: string, listener: (filename: string | null) => void): () => void {
  let watcher: FSWatcher | undefined = watch(directory, { persistent: false }, (_event, filename) => {
    listener(filename === null ? null : String(filename));
  });
  watcher.on("error", (error) => {
    logAgentd("mcp config watch failed", { error: error instanceof Error ? error.message : String(error) });
    watcher?.close();
    watcher = undefined;
  });
  return () => { watcher?.close(); watcher = undefined; };
}
