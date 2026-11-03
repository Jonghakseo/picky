import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  MAIN_CONVERSATION_HISTORY_TOOL,
  isMainBootstrapText,
  mainUserMessageText,
  type MainConversationRole,
} from "../domain/main-conversation-text.js";

/**
 * `conversation_history`: searches every main-agent Pi session in the main session folder, so
 * the main agent can find what the user asked hours or days ago after compaction or a new
 * session dropped it from context. It reads the session files only; nothing is copied or indexed
 * on disk.
 */

export interface MainConversationHistoryPort {
  /** The live main session file; its folder holds the earlier main sessions. */
  currentSessionFile(): string | undefined;
}

export interface MainHistoryMessage {
  at: string;
  role: MainConversationRole;
  text: string;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MESSAGE_CHARS = 600;

interface CachedSession { size: number; mtimeMs: number; messages: MainHistoryMessage[] }
const sessionCache = new Map<string, CachedSession>();

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part: unknown) => (part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string" ? [(part as { text: string }).text] : []))
    .join("\n");
}

/**
 * The conversation in one Pi session file, or an empty list when the file is not a main session.
 * A main session's first user message is Picky's bootstrap, or a `# Picky turn` in sessions
 * started before the bootstrap existed; Pickles start with `# Picky Pickle task`.
 */
export function mainHistoryMessagesFromSessionText(text: string): MainHistoryMessage[] {
  const messages: MainHistoryMessage[] = [];
  let sawUser = false;
  for (const line of text.split("\n")) {
    if (!line.includes("\"type\":\"message\"")) continue;
    let entry: { type?: unknown; timestamp?: unknown; message?: { role?: unknown; content?: unknown } };
    try {
      entry = JSON.parse(line) as typeof entry;
    } catch {
      continue;
    }
    if (entry.type !== "message" || !entry.message) continue;
    const at = typeof entry.timestamp === "string" ? entry.timestamp : "";
    const body = textOf(entry.message.content);
    if (entry.message.role === "user") {
      if (!sawUser && !isMainBootstrapText(body) && !body.trimStart().startsWith("# Picky turn")) return [];
      sawUser = true;
      const read = mainUserMessageText(body);
      if (read) messages.push({ at, role: read.role, text: read.text });
    } else if (entry.message.role === "assistant" && sawUser) {
      const answer = body.trim();
      // The bootstrap's `OK` is not part of the conversation.
      if (answer && !(messages.length === 0 && answer.length <= 8)) messages.push({ at, role: "assistant", text: answer });
    }
  }
  return messages;
}

async function sessionMessages(file: string): Promise<MainHistoryMessage[]> {
  const info = await stat(file);
  const cached = sessionCache.get(file);
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) return cached.messages;
  const messages = mainHistoryMessagesFromSessionText(await readFile(file, "utf8"));
  sessionCache.set(file, { size: info.size, mtimeMs: info.mtimeMs, messages });
  return messages;
}

export interface MainHistorySearch {
  query?: string;
  /** Only messages before this time; pass the oldest time of a page to read the next one. */
  before?: string;
  limit?: number;
}

/**
 * Matches newest first. A query matches a message holding every one of its words, case-insensitively.
 * A matched user message brings the reply right after it, since that reply is usually what the
 * user wants back; only matches count toward the limit.
 */
export async function searchMainConversationHistory(folder: string, search: MainHistorySearch): Promise<MainHistoryMessage[]> {
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(search.limit ?? DEFAULT_LIMIT)));
  const terms = (search.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const before = search.before ? Date.parse(search.before) : Number.NaN;
  // Pi names session files by their start time, and main sessions never overlap.
  const files = (await readdir(folder)).filter((name) => name.endsWith(".jsonl")).sort().reverse();
  const found: MainHistoryMessage[] = [];
  const shown = new Set<MainHistoryMessage>();
  let matches = 0;
  for (const name of files) {
    let messages: MainHistoryMessage[];
    try {
      messages = await sessionMessages(join(folder, name));
    } catch {
      continue;
    }
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]!;
      if (shown.has(message)) continue;
      if (Number.isFinite(before) && !(Date.parse(message.at) < before)) continue;
      const haystack = message.text.toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) continue;
      const reply = message.role === "user" ? messages[index + 1] : undefined;
      if (reply?.role === "assistant" && !shown.has(reply)) {
        found.push(reply);
        shown.add(reply);
      }
      found.push(message);
      shown.add(message);
      matches += 1;
      if (matches >= limit) return found;
    }
  }
  return found;
}

function excerpt(text: string, terms: readonly string[]): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= MESSAGE_CHARS) return flat;
  const hit = terms.length > 0 ? flat.toLowerCase().indexOf(terms[0]!) : -1;
  const start = hit > MESSAGE_CHARS / 3 ? hit - Math.floor(MESSAGE_CHARS / 3) : 0;
  const slice = flat.slice(start, start + MESSAGE_CHARS);
  return `${start > 0 ? "…" : ""}${slice}${start + MESSAGE_CHARS < flat.length ? "…" : ""}`;
}

/**
 * The Mac's local time with its UTC offset, such as `2026-11-03 14:25 +09:00`. Session files store
 * UTC, and a model reading `05:25Z` tends to tell the user "5:25" for a question asked at 14:25.
 */
export function localMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const offset = `${sign}${pad(Math.floor(Math.abs(offsetMinutes) / 60))}:${pad(Math.abs(offsetMinutes) % 60)}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())} ${offset}`;
}

export function formatMainHistory(messages: readonly MainHistoryMessage[], query: string | undefined): string {
  if (messages.length === 0) return query ? `No earlier message contains all of: ${query}. Try fewer or different words.` : "No earlier messages.";
  const terms = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  // Oldest first reads like the conversation; the note says how to page further back.
  const lines = [...messages].reverse().map((message) => `[${localMessageTime(message.at)}] ${message.role}: ${excerpt(message.text, terms)}`);
  lines.push("", `Newest first search, shown oldest first. For older matches, call again with before="${messages.at(-1)!.at}".`);
  return lines.join("\n");
}

const HistoryParams = Type.Object({
  query: Type.Optional(Type.String({ description: "Words that must all appear, in the message's language. Omit for the latest messages." })),
  before: Type.Optional(Type.String({ description: "ISO time; return only older messages. Use it to page back." })),
  limit: Type.Optional(Type.Number({ description: `1-${MAX_LIMIT}, default ${DEFAULT_LIMIT}.` })),
});

type ToolText = { content: Array<{ type: "text"; text: string }>; details: Record<string, unknown>; isError?: true };
const result = (text: string, details: Record<string, unknown> = {}): ToolText => ({ content: [{ type: "text", text }], details });

export function createMainConversationHistoryTool(port: MainConversationHistoryPort): ToolDefinition {
  return defineTool({
    name: MAIN_CONVERSATION_HISTORY_TOOL,
    label: "Conversation history",
    description:
      "Search your past conversation with the user, including messages dropped from context. Covers only this main conversation; for work inside a Pickle or Task, use `picky pickle-list` or the Task tool.",
    promptSnippet: `${MAIN_CONVERSATION_HISTORY_TOOL}: search earlier messages of this main conversation.`,
    promptGuidelines: [
      `If the user mentions something said earlier that is not in your context, search ${MAIN_CONVERSATION_HISTORY_TOOL} before saying you don't know.`,
    ],
    parameters: HistoryParams,
    async execute(_toolCallId, params): Promise<ToolText> {
      const sessionFile = port.currentSessionFile();
      if (!sessionFile) return result("No conversation history is available yet.");
      try {
        const messages = await searchMainConversationHistory(dirname(sessionFile), params);
        return result(formatMainHistory(messages, params.query), { count: messages.length });
      } catch (error) {
        return { ...result(error instanceof Error ? error.message : String(error), { error: true }), isError: true };
      }
    },
  });
}
