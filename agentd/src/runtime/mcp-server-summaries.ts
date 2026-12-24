import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LoadedMcpConfig, McpServerConfig } from "@earendil-works/pi-coding-agent";
import { renameWithRetrySync } from "../platform/atomic-file.js";

/**
 * Keeps the line of an MCP server in the system prompt the same before and after the server connects.
 *
 * Pi lists every server whose tools are not declared in the `mcp_servers` section of the system prompt, with a
 * one-line summary: the entry's `description` from `mcp.json`, or else the first line of the instructions the
 * server sends when it connects. Most entries have no `description` (the Hub's add dialog writes none), so the
 * line reads `- mcp__docs (codemode)` until the server has connected and `- mcp__docs (codemode): <summary>` after.
 * Servers connect in the background, so the first turn after a daemon starts (a new Pickle, a woken one, Picky
 * restarting) goes out with the bare line and the next one with the summary, and the changed system prompt makes
 * the session pay for its whole conversation again: 26 of 29 `system_changed` cache misses in the 28 hours of
 * prompt cache log read on 2026-11-17, 3.9M rewritten tokens. A server that drops and reconnects does it twice more.
 *
 * So Picky remembers the summary a server gave and hands it to Pi as the entry's `description` when a session
 * loads its servers. The line is then the same text from the first turn, whatever the connection does. The file
 * is a cache of what the servers said: deleting it costs one changed line per running session, nothing else.
 *
 * - An entry with its own `description` is left alone and never remembered.
 * - A summary belongs to the server an entry points at (its URL, or its command and arguments). An entry of the
 *   same name that points elsewhere starts without one.
 * - A session keeps the summary it loaded. A server that changes its instructions shows the new line in sessions
 *   started afterwards.
 *
 * Since Pi 1.10.0 a server with codemode tools is listed in the `codemode` section from the start, marked as connecting
 * until its tools are there (`mcp_servers` keeps only servers that failed or need a sign-in). The mark goes once it has
 * connected, and Pi appends that change to the conversation once. Both lines read the same entry `description`, so the
 * head of the prompt still stays the same and the appended update carries the summary the head already had.
 */
export const MCP_SERVER_SUMMARIES_FILE = "picky-mcp-server-summaries.json";

export function mcpServerSummariesPath(agentDir: string): string {
  return join(agentDir, MCP_SERVER_SUMMARIES_FILE);
}

interface StoredSummary {
  /** Which server the entry pointed at when it said this. */
  target: string;
  summary: string;
}

interface SummariesFile {
  version: 1;
  servers: Record<string, StoredSummary>;
}

/** What Pi shows of a server's instructions: the first line, trimmed. */
export function summaryOfInstructions(instructions: string | undefined): string {
  return (instructions?.split("\n", 1)[0] ?? "").trim();
}

function targetOf(config: McpServerConfig): string {
  const { url, command, args } = config as { url?: unknown; command?: unknown; args?: unknown };
  return createHash("sha1").update(JSON.stringify([url ?? null, command ?? null, args ?? null])).digest("hex").slice(0, 12);
}

function hasOwnDescription(config: McpServerConfig): boolean {
  return typeof config.description === "string" && config.description.trim().length > 0;
}

function readSummaries(path: string): SummariesFile {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<SummariesFile> | null;
    if (parsed?.version !== 1 || !parsed.servers || typeof parsed.servers !== "object") return { version: 1, servers: {} };
    const servers: Record<string, StoredSummary> = {};
    for (const [name, value] of Object.entries(parsed.servers)) {
      if (value && typeof value.target === "string" && typeof value.summary === "string" && value.summary) servers[name] = { target: value.target, summary: value.summary };
    }
    return { version: 1, servers };
  } catch {
    // Missing or unreadable: every server starts without a remembered summary.
    return { version: 1, servers: {} };
  }
}

/** The loaded servers, with a remembered summary as the `description` of each entry that has none. */
export function withRememberedSummaries(loaded: LoadedMcpConfig, path: string): LoadedMcpConfig {
  if (!loaded.servers.some((server) => !hasOwnDescription(server.config))) return loaded;
  const { servers: remembered } = readSummaries(path);
  return {
    ...loaded,
    servers: loaded.servers.map((server) => {
      const known = remembered[server.name];
      if (hasOwnDescription(server.config) || !known || known.target !== targetOf(server.config)) return server;
      return { ...server, config: { ...server.config, description: known.summary } };
    }),
  };
}

export interface ConnectedServerInstructions {
  /** The server's name in `mcp.json`. */
  name: string;
  instructions: string;
}

/**
 * Remembers what connected servers said. `servers` are the entries as `mcp.json` has them, without remembered
 * summaries. Returns whether the file changed. Several daemons write this file; each write starts from a fresh
 * read and replaces the file in one step, and two daemons that race write the same summaries.
 */
export function rememberMcpServerSummaries(path: string, servers: LoadedMcpConfig["servers"], connected: readonly ConnectedServerInstructions[]): boolean {
  const file = readSummaries(path);
  let changed = false;
  for (const { name, instructions } of connected) {
    const entry = servers.find((server) => server.name === name);
    const summary = summaryOfInstructions(instructions);
    if (!entry || hasOwnDescription(entry.config) || !summary) continue;
    const target = targetOf(entry.config);
    const known = file.servers[name];
    if (known?.target === target && known.summary === summary) continue;
    file.servers[name] = { target, summary };
    changed = true;
  }
  if (!changed) return false;
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`);
  renameWithRetrySync(temporary, path);
  return true;
}
