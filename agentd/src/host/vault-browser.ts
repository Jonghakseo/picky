import { chmodSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { EngineUnavailableError, invokeEngineTool, type EngineToolReply } from "../features/chrome/engine-client.js";
import { pickyDaemonRunning } from "../features/chrome/engine.js";
import { redactVaultValue } from "./vault-http.js";

/**
 * What the Vault's browser routes ask of the page (docs/vault-implementation.md 10.4, 10.5): read a tab's address, put a value in a field,
 * click, press Enter, and photograph the tab. `VaultBrowserPort` is the seam the service is tested through; `createEngineVaultBrowser`
 * carries it out on Picky's chrome-devtools-mcp daemon, over its socket (`engine-client.ts`).
 *
 * The engine's answer body is dropped: it can hold a snapshot of the page or the value. A failure comes up as `VaultBrowserError` with
 * a short sentence of the engine's own, the first line only, with the value taken out.
 */
export interface VaultBrowserPort {
  /** The tab's address now. */
  pageUrl(pageId: string): Promise<string>;
  fill(pageId: string, uid: string, value: string): Promise<void>;
  click(pageId: string, uid: string): Promise<void>;
  pressEnter(pageId: string): Promise<void>;
  /** The tab, or the element `uid` of it, as a PNG at `filePath`. */
  screenshot(pageId: string, uid: string | undefined, filePath: string): Promise<void>;
}

/** `unavailable`: Picky's daemon is not running or the tab is gone. `failed`: the daemon ran the command and it did not work. */
export class VaultBrowserError extends Error {
  constructor(readonly kind: "unavailable" | "failed", message: string) {
    super(message);
    this.name = "VaultBrowserError";
  }
}

export interface EngineVaultBrowserOptions {
  /** Whether Picky's own daemon runs. Tests answer for it. */
  running?: () => Promise<boolean>;
  invoke?: (tool: string, args: Record<string, unknown>) => Promise<EngineToolReply>;
}

/** A value this short (one digit of a code typed field by field) cannot be taken out of a sentence without ruining it, so the sentence is not used. */
const SHORT_VALUE_LENGTH = 2;

/** The engine's text for a failed command: its first line, cut, with the value (if any) taken out. */
function failureText(reply: EngineToolReply, value?: string): string {
  if (value !== undefined && value.length <= SHORT_VALUE_LENGTH) return "The command did not work.";
  const firstLine = reply.text.split("\n").find((line) => line.trim() !== "") ?? "The command did not work.";
  const clean = value ? redactVaultValue(firstLine, value, "") : firstLine;
  return clean.length > 200 ? `${clean.slice(0, 199)}…` : clean;
}

const TAB_LINE = /^(\d+): /;
const TAB_MARKS = / \[selected\](?: isolatedContext=\S+)?$/;

/** The text of a line's last parenthesis group, with its own parentheses balanced (an address can hold some). */
function lastParenthesized(line: string): string | undefined {
  if (!line.endsWith(")")) return undefined;
  let depth = 0;
  for (let at = line.length - 1; at >= 0; at -= 1) {
    if (line[at] === ")") depth += 1;
    else if (line[at] === "(") {
      depth -= 1;
      if (depth === 0) return line.slice(at + 1, -1);
    }
  }
  return undefined;
}

/**
 * The tab's address from the engine's own text, for when its structured answer has no list: the `## Pages` section, one tab to a line
 * (`id: title (address)`, the selected one marked). A title is page text, so a line that claims an id twice is not trusted: no address.
 */
function tabUrlFromText(text: string, pageId: string): string | undefined {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => /^## (?:Extension )?Pages\s*$/.test(line));
  if (start < 0) return undefined;
  const found: Array<string | undefined> = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2} /.test(line)) break;
    if (TAB_LINE.exec(line)?.[1] === pageId) found.push(lastParenthesized(line.replace(TAB_MARKS, "")));
  }
  return found.length === 1 ? found[0] : undefined;
}

export function createEngineVaultBrowser(options: EngineVaultBrowserOptions = {}): VaultBrowserPort {
  const running = options.running ?? pickyDaemonRunning;
  const invoke = options.invoke ?? ((tool, args) => invokeEngineTool(tool, args));
  const page = (pageId: string): number => Number(pageId);

  async function call(tool: string, args: Record<string, unknown>, value?: string): Promise<EngineToolReply> {
    let reply: EngineToolReply;
    try {
      reply = await invoke(tool, args);
    } catch (error) {
      if (error instanceof EngineUnavailableError) throw new VaultBrowserError("unavailable", error.message);
      throw new VaultBrowserError("failed", "The browser command could not be sent.");
    }
    if (reply.isError) throw new VaultBrowserError("failed", failureText(reply, value));
    return reply;
  }

  return {
    async pageUrl(pageId) {
      // An engine command starts a daemon of its own when none runs (engine.ts); asking first keeps the Host from starting one.
      let up: boolean;
      try {
        up = await running();
      } catch {
        up = false;
      }
      if (!up) throw new VaultBrowserError("unavailable", "Picky's Chrome connection is not running.");
      const reply = await call("list_pages", {});
      const pages = (reply.structured as { pages?: unknown } | undefined)?.pages;
      if (Array.isArray(pages)) {
        const tab = pages.find((entry: unknown) => typeof entry === "object" && entry !== null && String((entry as { id?: unknown }).id) === pageId);
        const url = (tab as { url?: unknown } | undefined)?.url;
        if (typeof url !== "string") throw new VaultBrowserError("unavailable", "That tab is not open.");
        return url;
      }
      // The engine's structured answer has no tab list (an engine that changed it): the text of the answer still has one.
      const url = tabUrlFromText(reply.text, pageId);
      if (url === undefined) throw new VaultBrowserError("unavailable", "Picky could not read the list of open tabs.");
      return url;
    },
    async fill(pageId, uid, value) { await call("fill", { pageId: page(pageId), uid, value }, value); },
    async click(pageId, uid) { await call("click", { pageId: page(pageId), uid }); },
    async pressEnter(pageId) { await call("press_key", { pageId: page(pageId), key: "Enter" }); },
    async screenshot(pageId, uid, filePath) { await call("take_screenshot", { pageId: page(pageId), filePath, format: "png", ...(uid !== undefined ? { uid } : {}) }); },
  };
}

// MARK: The folder the enrollment's picture lives in

/** `<appSupportDir>/Host/vault-tmp`: private to the user (0700), so a picture in it is not readable by anyone else even for the moment it exists. */
export function vaultTmpDir(appSupportDir: string): string {
  return path.join(appSupportDir, "Host", "vault-tmp");
}

/** Creates the folder with its mode (also when it existed with another) and removes what an earlier run left in it. */
export function prepareVaultTmp(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  for (const name of readdirSync(dir)) rmSync(path.join(dir, name), { recursive: true, force: true });
}
