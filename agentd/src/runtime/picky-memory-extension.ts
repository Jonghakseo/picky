import { defineTool, type ExtensionAPI, type ExtensionContext, type InlineExtension, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { logAgentd } from "../local-log.js";
import {
  formatMemoryIndexUpdate,
  isMemoryIndexListing,
  isMemoryIndexUpdate,
  MEMORY_INDEX_ENTRY_TYPE,
  MEMORY_INDEX_UPDATE_TYPE,
  planMemoryIndexTurn,
  type MemoryIndexListing,
  type MemoryIndexSessionState,
  type MemoryIndexUpdate,
} from "../features/memory/memory-index.js";
import { MemoryToolbox, toolMemoryId, type AgentMemorySession, type MemoryToolContext, type MemoryToolResult, type MemoryToolStore, type ToolMemory } from "../features/memory/memory-tools.js";
import type { MemoryTier } from "../features/memory/types.js";
import { isExtensionOfPackage, MEMORY_LAYER_PACKAGE_FOLDER } from "./replaced-extensions.js";

/**
 * Long-term memory for every Pi session Picky runs (the main agent, Pickles, and Task workers): the `memory_remember`,
 * `memory_recall`, `memory_forget`, and `memory_list` tools and the `[Memory Layer]` title index at the end of the
 * system prompt. The index is frozen per session and later changes are told in a hidden message, so a memory change
 * does not rewrite the prompt cache of every running session (`features/memory/memory-index.ts`). It replaces the user-installed `@ryan_nookpi/pi-extension-memory-layer` inside Picky, with the same
 * tool names, replies, and files under `~/.pi/memory`, so memories saved before and by a Pi CLI keep working.
 *
 * The main agent and Pickles get it as an inline extension, and `replaced-extensions.ts` leaves the package out of
 * those sessions. A Task worker is the bundled Pi CLI in its own process, which loads the user's packages itself and
 * offers no way to leave one out, so `task/worker-memory.ts` installs it beside them (`besideUserExtensions`).
 *
 * Left out on purpose: the `/remember` and `/memory` commands. They open terminal dialogs Picky has no surface for;
 * the Hub Memory page lists, edits, and deletes memories instead. The one-time `user.json` migration of releases
 * before 0.3 is not ported either.
 */
export const PICKY_MEMORY_EXTENSION_NAME = "picky-memory";

/** What the runtime needs to offer memory: the file store and the rule that names a folder's project. */
export interface PickyMemoryAccess {
  store: MemoryToolStore;
  projectIdOf: (cwd: string) => Promise<string>;
  /** Where a failure that must not fail the turn is noted. Defaults to agentd's log. */
  log?: (message: string, fields: Record<string, string | number>) => void;
}

export interface PickyMemoryInstallOptions {
  /**
   * Set in a process that also loads the user's own extensions, where the Memory Layer package may be one of them.
   *
   * - The tools are registered when the session starts, not while extensions load. The CLI exits when two
   *   extensions register one tool name during loading; a later registration is not checked, and the first extension
   *   in load order then answers the name. Extensions given on the command line load first, so that is this one.
   * - While the package is loaded it appends its own index after this handler, rebuilt every turn, so this one
   *   neither appends a second copy nor announces changes. It still records which memories the index listed.
   */
  besideUserExtensions?: boolean;
}

const ScopeSchema = Type.Union([Type.Literal("agent"), Type.Literal("user"), Type.Literal("project")], {
  description: "Storage scope. 'agent' is private to the current session, 'user' is personal cross-project memory, and 'project' is repo-specific memory.",
});

const TierSchema = Type.Union([Type.Literal("profile"), Type.Literal("log"), Type.Literal("note")], {
  description: "Importance tier. profile stores lasting facts, preferences, and rules; log stores decisions or history; note stores working or tentative context. memory_recall prioritizes profile, then log, then note. Defaults to profile; no automatic expiry.",
});

const RememberParams = Type.Object({
  content: Type.String({ description: "Content to remember (the fact, rule, or lesson to store in memory)" }),
  title: Type.Optional(Type.String({ description: "Short one-line title/summary for the memory (auto-generated if omitted)" })),
  scope: ScopeSchema,
  tier: Type.Optional(TierSchema),
  topic: Type.Optional(Type.String({
    description: "Topic slug to group this memory under (e.g. 'coding-rules', 'tooling', 'domain'). Strongly prefer reusing an existing topic shown in the Memory Layer index; only create a new short english slug when the topic is clearly different. Omit to default to 'general'.",
  })),
});

const RecallParams = Type.Object({
  query: Type.Optional(Type.String({ description: "Search query (keywords or natural language) to find relevant memories. Returns a summary list with IDs." })),
  id: Type.Optional(Type.String({ description: "Memory entry ID for detail lookup. Returns the full content of a specific memory." })),
  scope: Type.Optional(ScopeSchema),
  tier: Type.Optional(TierSchema),
});

const ForgetParams = Type.Object(
  { id: Type.String({ description: "Memory entry ID from memory_recall({ query }); identifies exactly which memory to remove." }) },
  { additionalProperties: false },
);

const ListParams = Type.Object({ scope: Type.Optional(ScopeSchema), tier: Type.Optional(TierSchema) });

export function createPickyMemoryExtension(access: PickyMemoryAccess, sessionId: string): InlineExtension {
  return {
    name: PICKY_MEMORY_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => installPickyMemory(pi, access, sessionId),
  };
}

/** Whether the Memory Layer package is loaded in this process. It registers its commands while extensions load. */
function memoryLayerPackageLoaded(pi: Pick<ExtensionAPI, "getCommands">): boolean {
  return pi.getCommands().some((command) => command.source === "extension" && isExtensionOfPackage(command.sourceInfo.path, MEMORY_LAYER_PACKAGE_FOLDER));
}

export function installPickyMemory(pi: ExtensionAPI, access: PickyMemoryAccess, sessionId: string, options: PickyMemoryInstallOptions = {}): void {
  const log = access.log ?? logAgentd;
  const toolbox = new MemoryToolbox({
    store: access.store,
    projectIdOf: access.projectIdOf,
    log: (message, fields) => log(message, { sessionId, ...fields }),
  });
  const context = (ctx: ExtensionContext): MemoryToolContext => ({ cwd: ctx.cwd, agent: agentMemorySession(pi, ctx) });
  const reply = (result: MemoryToolResult) => ({ content: [{ type: "text" as const, text: result.text }], details: result.details });
  const failing = async (label: string, work: () => Promise<MemoryToolResult>) => {
    try {
      return reply(await work());
    } catch (error) {
      throw new Error(`${label} failed: ${error instanceof Error ? error.message : "unknown"}`);
    }
  };

  const tools: ToolDefinition[] = [defineTool({
    name: "memory_remember",
    label: "Memory Remember",
    description:
      "Save a fact, rule, or lesson to the user's long-term memory. " +
      "Call this when the user asks you to remember something, or states a rule or preference to apply from now on. " +
      "Choose a scope: 'agent' for the current session only, 'user' for cross-project preferences, " +
      "or 'project' for repo-specific decisions. Choose a tier: profile (highest priority), log, or note; it defaults to profile. " +
      "Saving a title that already exists in the same scope and topic replaces that memory.",
    parameters: RememberParams,
    execute: (_toolCallId, params, _signal, _onUpdate, ctx) => failing("Remember", () => toolbox.remember(params, context(ctx))),
  }), defineTool({
    name: "memory_recall",
    label: "Memory Recall",
    description:
      "Search explicitly saved facts, preferences, and rules across user, project, and current-session memory scopes, not conversation history. " +
      "memory_recall({ query }) returns matching summaries ordered profile, log, note. " +
      "memory_recall({ id }) returns one entry, while scope and tier filters apply to every mode.",
    parameters: RecallParams,
    execute: (_toolCallId, params, _signal, _onUpdate, ctx) => failing("Recall", () => toolbox.recall(params, context(ctx))),
  }), defineTool({
    name: "memory_forget",
    label: "Memory Forget",
    description:
      "Remove a memory from active recall by its ID from memory_recall({ query }). " +
      "User/project entries are deleted from storage; agent entries are logically deleted and remain in session history. " +
      "Use when the user asks you to forget something, or a stored rule is no longer valid.",
    parameters: ForgetParams,
    execute: (_toolCallId, params, _signal, _onUpdate, ctx) => failing("Forget", () => toolbox.forget(params, context(ctx))),
  }), defineTool({
    name: "memory_list",
    label: "Memory List",
    description: "List accessible memories. Optionally filter by scope (agent, user, project) and tier (profile, log, note).",
    parameters: ListParams,
    execute: (_toolCallId, params, _signal, _onUpdate, ctx) => failing("List", () => toolbox.list(params, context(ctx))),
  })] as ToolDefinition[];

  if (options.besideUserExtensions) {
    let registered = false;
    pi.on("session_start", () => {
      if (registered) return;
      registered = true;
      for (const tool of tools) pi.registerTool(tool);
    });
  } else {
    for (const tool of tools) pi.registerTool(tool);
  }

  pi.on("before_agent_start", async (event, ctx) => {
    let current: MemoryIndexListing | undefined;
    try {
      current = await toolbox.indexListing(context(ctx));
    } catch (error) {
      // A turn runs on the list the session already has rather than failing on it.
      log("memory index not built", { sessionId, error: error instanceof Error ? error.message : String(error) });
    }
    if (options.besideUserExtensions && memoryLayerPackageLoaded(pi)) return undefined;
    try {
      // From here to the return nothing waits, so the session file cannot change between the read and the write.
      const owner = ctx.sessionManager.getSessionId() ?? "";
      const turn = planMemoryIndexTurn(memoryIndexSessionState(ctx, owner), current);
      if (turn.freeze) pi.appendEntry<MemoryIndexEntryPayload>(MEMORY_INDEX_ENTRY_TYPE, { schemaVersion: SCHEMA_VERSION, ownerSessionId: owner, ...turn.freeze });
      if (!turn.prompt && !turn.update) return undefined;
      return {
        ...(turn.prompt ? { systemPrompt: event.systemPrompt + turn.prompt } : {}),
        ...(turn.update ? {
          message: {
            customType: MEMORY_INDEX_UPDATE_TYPE,
            content: formatMemoryIndexUpdate(turn.update),
            display: false,
            details: { schemaVersion: SCHEMA_VERSION, ...turn.update } satisfies MemoryIndexUpdatePayload,
          },
        } : {}),
      };
    } catch (error) {
      log("memory index not sent", { sessionId, error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  });
}

// ── The index a session was given ────────────────────────────────────────────
// Read from the session file at every turn, so a restart, a woken Pickle, a rewind, and a fork all get the answer
// the file gives. Nothing about the index is remembered in the process.

type MemoryIndexEntryPayload = MemoryIndexListing & { schemaVersion: number; ownerSessionId: string };
type MemoryIndexUpdatePayload = MemoryIndexUpdate & { schemaVersion: number };

function hasSchema(value: unknown): value is { schemaVersion: number } {
  return !!value && typeof value === "object" && (value as { schemaVersion?: unknown }).schemaVersion === SCHEMA_VERSION;
}

export function memoryIndexSessionState(ctx: Pick<ExtensionContext, "sessionManager">, owner: string): MemoryIndexSessionState {
  let base: MemoryIndexListing | undefined;
  let lastBase: MemoryIndexListing | undefined;
  for (const entry of ctx.sessionManager.getBranch()) {
    // A compaction rewrites the context, so the turn after it is free to send a new list.
    if (entry.type === "compaction") base = undefined;
    if (entry.type !== "custom" || entry.customType !== MEMORY_INDEX_ENTRY_TYPE) continue;
    const data = entry.data;
    // A fork copies its parent's entries: the parent's list names session memories the fork cannot read.
    if (!hasSchema(data) || !isMemoryIndexListing(data) || (data as Partial<MemoryIndexEntryPayload>).ownerSessionId !== owner) continue;
    base = { lines: data.lines, text: data.text };
    lastBase = base;
  }
  // Every update the model still reads, whoever wrote it and wherever it stands relative to the list: one a
  // compaction kept, or one copied from the parent of a fork, is read as well.
  const updates: MemoryIndexUpdate[] = [];
  for (const { sourceEntry, messages } of ctx.sessionManager.buildSessionProjection().entries) {
    if (sourceEntry.type !== "custom_message" || sourceEntry.customType !== MEMORY_INDEX_UPDATE_TYPE || messages.length === 0) continue;
    const details = sourceEntry.details;
    if (hasSchema(details) && isMemoryIndexUpdate(details)) updates.push({ added: details.added, removed: details.removed });
  }
  return { base, lastBase, updates };
}

// ── Session memories ─────────────────────────────────────────────────────────
// The entry types and payloads of the extension's `agent-store.ts`, so a session that saved `agent` memories with it
// still has them. `ownerSessionId` keeps entries copied into a fork invisible to that fork.

const ENTRY_TYPE = "memory-layer-agent";
const DELETE_ENTRY_TYPE = "memory-layer-agent-delete";
const SCHEMA_VERSION = 1;

interface AgentMemoryPayload {
  schemaVersion: number;
  ownerSessionId: string;
  topic: string;
  title: string;
  content: string;
  tier: MemoryTier;
}

function isTier(value: unknown): value is MemoryTier {
  return value === "profile" || value === "log" || value === "note";
}

function isAgentMemoryPayload(value: unknown): value is AgentMemoryPayload {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return data.schemaVersion === SCHEMA_VERSION && typeof data.ownerSessionId === "string" && typeof data.topic === "string"
    && typeof data.title === "string" && typeof data.content === "string" && isTier(data.tier);
}

function isAgentMemoryDeletePayload(value: unknown): value is { ownerSessionId: string; id: string } {
  if (!value || typeof value !== "object") return false;
  const data = value as Record<string, unknown>;
  return data.schemaVersion === SCHEMA_VERSION && typeof data.ownerSessionId === "string" && typeof data.id === "string";
}

export function agentMemorySession(pi: Pick<ExtensionAPI, "appendEntry">, ctx: Pick<ExtensionContext, "sessionManager">): AgentMemorySession {
  const sessionId = () => ctx.sessionManager.getSessionId() || undefined;
  return {
    sessionId,
    load: () => {
      const owner = sessionId();
      if (!owner) return [];
      const memories = new Map<string, ToolMemory>();
      for (const entry of ctx.sessionManager.getEntries()) {
        if (entry.type !== "custom") continue;
        if (entry.customType === ENTRY_TYPE && isAgentMemoryPayload(entry.data) && entry.data.ownerSessionId === owner) {
          const memory: ToolMemory = { scope: "agent", projectId: owner, topic: entry.data.topic, title: entry.data.title, content: entry.data.content, tier: entry.data.tier };
          memories.set(toolMemoryId(memory), memory);
        }
        if (entry.customType === DELETE_ENTRY_TYPE && isAgentMemoryDeletePayload(entry.data) && entry.data.ownerSessionId === owner) {
          memories.delete(entry.data.id);
        }
      }
      return [...memories.values()];
    },
    save: (memory) => {
      const owner = sessionId();
      if (!owner) throw new Error("agent scope requires an active session.");
      pi.appendEntry<AgentMemoryPayload>(ENTRY_TYPE, { schemaVersion: SCHEMA_VERSION, ownerSessionId: owner, ...memory });
    },
    remove: (memory) => {
      const owner = sessionId();
      if (memory.scope !== "agent" || !owner || memory.projectId !== owner) throw new Error("agent memory does not belong to the current session");
      pi.appendEntry(DELETE_ENTRY_TYPE, { schemaVersion: SCHEMA_VERSION, ownerSessionId: owner, id: toolMemoryId(memory) });
    },
  };
}
