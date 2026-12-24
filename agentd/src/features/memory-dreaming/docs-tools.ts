import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isInside, toNativePath } from "../../platform/paths.js";
import { redactSecrets } from "./principles.js";

/**
 * Read-only tools that let the cleanup model check whether a rule is already written down before it proposes adding
 * it. They read documentation only: files with an allowed extension, inside the given folders, after symlinks are
 * resolved. Configuration files (`.json`, `.yaml`, `.env`, ...) and files without an extension, such as SSH keys, are
 * never read, and what is read has secrets masked. See docs/memory-dreaming.md.
 */
export const DOC_EXTENSIONS = [".md", ".mdx", ".txt", ".rst"] as const;

/** Same shape as `RuntimeHelperTool` in runtime/types.ts (which imports the Pi SDK, so it is not imported here). */
export interface DocsTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  execute(args: Record<string, unknown>, signal: AbortSignal | undefined): Promise<string>;
}

/** Folders never entered: dependencies, build output, version control, and hidden folders. */
const SKIPPED_DIRS = new Set(["node_modules", "build", "dist", "DerivedData", "Pods", "vendor", "coverage"]);
const MAX_FILE_BYTES = 1_000_000;
const MAX_FILES_SEARCHED = 5_000;
const MAX_MATCHES = 40;
const MAX_LINE_CHARS = 240;
const READ_MAX_LINES = 300;
const READ_MAX_CHARS = 30_000;
const LIST_MAX_ENTRIES = 200;

export interface DocsToolset {
  tools: DocsTool[];
  /** Whether the model searched or read anything, so an `add` can be held to having checked first. */
  checked(): boolean;
}

/** `roots` are absolute folders; ones that do not exist are left out. */
export async function docsTools(roots: readonly string[]): Promise<DocsToolset | undefined> {
  const real: string[] = [];
  for (const root of roots) {
    const resolved = await realpath(root).catch(() => undefined);
    if (resolved && (await stat(resolved).catch(() => undefined))?.isDirectory() && !real.includes(resolved)) real.push(resolved);
  }
  if (real.length === 0) return undefined;
  let checked = false;

  /** The real path of `input` when it is inside a root, else an error the model sees. */
  const resolve = async (input: unknown): Promise<string> => {
    const raw = typeof input === "string" && input.trim() ? toNativePath(input.trim()) : real[0]!;
    const absolute = path.isAbsolute(raw) ? raw : path.join(real[0]!, raw);
    const resolved = await realpath(absolute).catch(() => {
      throw new Error(`${raw} does not exist.`);
    });
    if (!real.some((root) => isInside(root, resolved))) {
      throw new Error(`${raw} is outside the folders you can read: ${real.join(", ")}.`);
    }
    return resolved;
  };

  const search: DocsTool = {
    name: "docs_search",
    description: `Search documentation files (${DOC_EXTENSIONS.join(", ")}) for a case-insensitive regular expression. Returns matching lines as path:line: text.`,
    parameters: {
      type: "object", additionalProperties: false, required: ["pattern"],
      properties: {
        pattern: { type: "string", description: "Regular expression, matched case-insensitively. Prefer distinctive words of the rule." },
        path: { type: "string", description: "Folder or file to search. Defaults to every readable folder." },
      },
    },
    execute: async (args, signal) => {
      checked = true;
      let regex: RegExp;
      try {
        regex = new RegExp(String(args.pattern ?? ""), "i");
      } catch (error) {
        throw new Error(`Invalid pattern: ${(error as Error).message}`);
      }
      const starts = typeof args.path === "string" && args.path.trim() ? [await resolve(args.path)] : real;
      const matches: string[] = [];
      let files = 0;
      for (const start of starts) for await (const file of documents(start, real)) {
        if (signal?.aborted || matches.length >= MAX_MATCHES || ++files > MAX_FILES_SEARCHED) break;
        const text = await readDocument(file);
        if (text === undefined) continue;
        const lines = text.split("\n");
        for (let index = 0; index < lines.length && matches.length < MAX_MATCHES; index += 1) {
          if (regex.test(lines[index]!)) matches.push(`${file}:${index + 1}: ${clip(lines[index]!.trim())}`);
        }
      }
      if (matches.length === 0) return "No matches.";
      return redactSecrets(matches.join("\n") + (matches.length >= MAX_MATCHES ? `\n(first ${MAX_MATCHES} matches)` : ""));
    },
  };

  const read: DocsTool = {
    name: "docs_read",
    description: `Read lines of one documentation file (${DOC_EXTENSIONS.join(", ")}). Lines are numbered.`,
    parameters: {
      type: "object", additionalProperties: false, required: ["path"],
      properties: {
        path: { type: "string" },
        offset: { type: "integer", minimum: 1, description: "First line to read, 1-based. Default 1." },
        limit: { type: "integer", minimum: 1, maximum: READ_MAX_LINES, description: `Lines to read. Default ${READ_MAX_LINES}.` },
      },
    },
    execute: async (args) => {
      checked = true;
      const file = await resolve(args.path);
      if (!isDocument(file)) throw new Error(`Only documentation files can be read (${DOC_EXTENSIONS.join(", ")}).`);
      const text = await readDocument(file);
      if (text === undefined) throw new Error(`${file} is not a readable file of at most ${MAX_FILE_BYTES} bytes.`);
      const lines = text.split("\n");
      const offset = Math.max(1, Number(args.offset) || 1);
      const limit = Math.min(READ_MAX_LINES, Math.max(1, Number(args.limit) || READ_MAX_LINES));
      const body = lines.slice(offset - 1, offset - 1 + limit).map((line, index) => `${offset + index}: ${line}`).join("\n");
      const more = offset - 1 + limit < lines.length ? `\n(${lines.length} lines in total)` : "";
      return redactSecrets(body.length > READ_MAX_CHARS ? `${body.slice(0, READ_MAX_CHARS)}…` : body) + more;
    },
  };

  const list: DocsTool = {
    name: "docs_list",
    description: "List the folders and documentation files in a folder.",
    parameters: {
      type: "object", additionalProperties: false, required: [],
      properties: { path: { type: "string", description: "Folder to list. Defaults to the first folder." } },
    },
    execute: async (args) => {
      const folder = await resolve(args.path);
      const entries = await readdir(folder, { withFileTypes: true });
      const shown = entries
        .filter((entry) => (entry.isDirectory() && !skipsDir(entry.name)) || (entry.isFile() && isDocument(entry.name)))
        .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
        .sort()
        .slice(0, LIST_MAX_ENTRIES);
      return shown.length > 0 ? `${folder}\n${shown.join("\n")}` : `${folder} has no folders or documentation files.`;
    },
  };

  return { tools: [search, read, list], checked: () => checked };
}

function isDocument(file: string): boolean {
  return (DOC_EXTENSIONS as readonly string[]).includes(path.extname(file).toLowerCase());
}

function skipsDir(name: string): boolean {
  return name.startsWith(".") || SKIPPED_DIRS.has(name);
}

/** Documentation files under `start`, without following symlinks (`readdir` reports a link as neither file nor folder). */
async function* documents(start: string, roots: readonly string[]): AsyncGenerator<string> {
  const info = await stat(start).catch(() => undefined);
  if (info?.isFile()) {
    if (isDocument(start)) yield start;
    return;
  }
  const pending = [start];
  while (pending.length > 0) {
    const folder = pending.shift()!;
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((lhs, rhs) => lhs.name.localeCompare(rhs.name))) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory() && !skipsDir(entry.name)) pending.push(full);
      else if (entry.isFile() && isDocument(entry.name) && roots.some((root) => isInside(root, full))) yield full;
    }
  }
}

async function readDocument(file: string): Promise<string | undefined> {
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile() || info.size > MAX_FILE_BYTES) return undefined;
  return await readFile(file, "utf8").catch(() => undefined);
}

function clip(line: string): string {
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS - 1)}…` : line;
}
