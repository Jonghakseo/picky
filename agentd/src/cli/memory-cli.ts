import { readFile } from "node:fs/promises";
import { Option, type Command } from "commander";
import { MEMORY_TIERS, MemoryStoreError, validateMemoryDraft, type MemoryDraft, type MemoryEntry, type MemoryScope, type MemorySnapshot, type MemoryTier } from "../features/memory/memory-store.js";
import { searchMemoryEntries } from "../features/memory/memory-tools.js";
import type { EventEnvelope } from "../protocol.js";
import { printResult, type CliDeps } from "./cli-deps.js";
import { PickyCliServerError } from "./ws-client.js";

/**
 * `picky memory-*`: the `user` and `project` memories, read and changed through the commands the Hub's Memory page uses. The CLI
 * never touches the memory files itself. What it reads is not counted as a recall.
 */

type MemoryOperationEvent = Extract<EventEnvelope, { type: "memoryOperationCompleted" }>;

interface MemoryFilterOptions {
  scope?: MemoryScope;
  project?: string;
  tier?: MemoryTier;
  topic?: string;
  json?: boolean;
}

interface MemoryEditOptions {
  title?: string;
  content?: string;
  contentFile?: string;
  topic?: string;
  tier?: MemoryTier;
  yes?: boolean;
  json?: boolean;
}

type MemoryChanges = Partial<Record<"topic" | "title" | "tier" | "content", { from: string; to: string }>>;

/** Changing a memory can wait for another session's write to finish. */
const MEMORY_TIMEOUT_MS = 30_000;
const MEMORY_SCOPES: readonly MemoryScope[] = ["user", "project"];

function memoryLabel(memory: MemoryEntry): string {
  const scope = memory.projectId === null ? memory.scope : `${memory.scope}:${memory.projectId}`;
  return `[${scope}/${memory.tier}] ${memory.topic}/${memory.title}`;
}

function memoryLines(snapshot: MemorySnapshot, memories: readonly MemoryEntry[]): string[] {
  return [`# memories=${memories.length}`, ...memories.map((memory) => `${memory.memoryId}\t${memoryLabel(memory)}`), ...readErrorLines(snapshot)];
}

function readErrorLines(snapshot: MemorySnapshot): string[] {
  return snapshot.readErrors.map((file) => `# could not read: ${file}`);
}

function memoryDetailLines(memory: MemoryEntry): string[] {
  const { usage, locks } = memory;
  const locked = locks ? (["move", "edit", "delete"] as const).filter((kind) => locks[kind]) : [];
  return [
    `${memory.memoryId}\t${memoryLabel(memory)}`,
    ...(usage?.savedAt ? [`saved: ${usage.savedAt}${usage.savedAtApprox ? " or earlier" : ""}`] : []),
    ...(usage ? [`read by conversations: ${usage.recallCount}`] : []),
    ...(locked.length > 0 ? [`locked against automatic cleanup: ${locked.join(", ")}`] : []),
    "",
    memory.content,
  ];
}

function changesBetween(memory: MemoryEntry, draft: MemoryDraft): MemoryChanges {
  const { topic, entry } = validateMemoryDraft(draft, memory);
  const next = { topic, ...entry };
  const changes: MemoryChanges = {};
  for (const field of ["topic", "title", "tier", "content"] as const) {
    if (memory[field] !== next[field]) changes[field] = { from: memory[field], to: next[field] };
  }
  return changes;
}

function changeLines(changes: MemoryChanges): string[] {
  return Object.entries(changes).flatMap(([field, { from, to }]) => (field === "content"
    ? ["content, now:", from, "content, after:", to]
    : [`${field}: ${from} -> ${to}`]));
}

function withFilters(command: Command): Command {
  return command
    .addOption(new Option("--scope <scope>", "Only memories shared across projects (user) or kept for one project (project)").choices([...MEMORY_SCOPES]))
    .option("--project <id>", "Only this project's memories, by the project id the list prints, such as github-com-owner-repo")
    .addOption(new Option("--tier <tier>", "Only memories of this importance").choices([...MEMORY_TIERS]))
    .option("--topic <topic>", "Only memories in this topic, as the list prints it");
}

/** `saveMemory` replaces every field, so the ones not passed are sent as they are now. */
function mergedDraft(memory: MemoryEntry, options: MemoryEditOptions, content: string | undefined): MemoryDraft {
  return {
    scope: memory.scope,
    projectId: memory.projectId,
    topic: options.topic ?? memory.topic,
    title: options.title ?? memory.title,
    content: content ?? memory.content,
    tier: options.tier ?? memory.tier,
  };
}

/** What the commands share: reading the memories, finding one, and sending one change. */
function memoryClient(deps: CliDeps) {
  const snapshotOf = async (): Promise<MemorySnapshot> => {
    const event = await deps.send({ type: "listMemories" }, (candidate, id) => (candidate.type === "memoryList" && candidate.commandId === id ? candidate : null), { timeoutMs: MEMORY_TIMEOUT_MS });
    if (!event.ok || !event.snapshot) throw new PickyCliServerError("memory_list_failed", event.errorMessage ?? "Could not list memories");
    return event.snapshot;
  };

  const filtered = async (options: MemoryFilterOptions): Promise<{ snapshot: MemorySnapshot; memories: MemoryEntry[] }> => {
    if (options.project !== undefined && options.scope === "user") deps.fail("--project cannot be combined with --scope user", 64);
    const snapshot = await snapshotOf();
    const memories = snapshot.entries.filter((memory) => (options.scope === undefined || memory.scope === options.scope)
      && (options.project === undefined || memory.projectId === options.project)
      && (options.tier === undefined || memory.tier === options.tier)
      && (options.topic === undefined || memory.topic === options.topic));
    return { snapshot, memories };
  };

  /** Prints the refusal with --json, then fails with it. `outcome` says what did not happen, as in `{ removed: false }`. */
  const refuse = (memoryId: string, outcome: object, errorCode: string, errorMessage: string, json: boolean | undefined): never => {
    if (json) printResult(deps, true, { memoryId, ...outcome, errorCode, errorMessage }, "");
    return deps.fail(errorMessage, 1);
  };

  const find = async (memoryId: string, outcome: object, json: boolean | undefined): Promise<MemoryEntry> => {
    const snapshot = await snapshotOf();
    const memory = snapshot.entries.find((candidate) => candidate.memoryId === memoryId);
    if (memory) return memory;
    const unread = snapshot.readErrors.length > 0 ? ` Some memory files could not be read: ${snapshot.readErrors.join(", ")}.` : "";
    return refuse(memoryId, outcome, "notFound", `No memory has the id "${memoryId}". An id changes when the memory is edited; find the current one with \`picky memory-list\` or \`picky memory-search\`.${unread}`, json);
  };

  const operate = (command: { type: string; [key: string]: unknown }): Promise<MemoryOperationEvent> => deps.send(command, (event, id) => (event.type === "memoryOperationCompleted" && event.commandId === id ? event : null), { timeoutMs: MEMORY_TIMEOUT_MS });

  return { filtered, refuse, find, operate };
}

export function registerMemoryCommands(program: Command, deps: CliDeps): void {
  registerReadCommands(program, deps);
  registerChangeCommands(program, deps);
}

function registerReadCommands(program: Command, deps: CliDeps): void {
  const run = deps.run;
  const { filtered, find } = memoryClient(deps);

  withFilters(program.command("memory-list"))
    .description("List the memories Picky and Pickles keep across conversations: each one's id, scope, importance, topic, and title. Memories saved for one session only are not included.")
    .option("--json", "Emit { schemaVersion: 1, memories, projects, readErrors } to stdout, with each memory's content")
    .action(async (options: MemoryFilterOptions) => {
      await run(async () => {
        const { snapshot, memories } = await filtered(options);
        printResult(deps, options.json, { memories, projects: snapshot.projects, readErrors: snapshot.readErrors }, memoryLines(snapshot, memories));
      });
    });

  withFilters(program.command("memory-search <query>"))
    .description("Search memory titles, topics, and content, in the order Picky's own memory_recall ranks them: profile before log before note, then the best match.")
    .option("--json", "Emit { schemaVersion: 1, query, memories, readErrors } to stdout, with each memory's content")
    .action(async (query: string, options: MemoryFilterOptions) => {
      await run(async () => {
        if (!query.trim()) deps.fail("The query is empty", 64);
        const { snapshot, memories } = await filtered(options);
        const matches = searchMemoryEntries(memories, query);
        printResult(deps, options.json, { query, memories: matches, readErrors: snapshot.readErrors }, memoryLines(snapshot, matches));
      });
    });

  program
    .command("memory-show <id>")
    .description("Print one memory in full. Reading it here does not count as a conversation reading it.")
    .option("--json", "Emit { schemaVersion: 1, memory } to stdout")
    .action(async (id: string, options: { json?: boolean }) => {
      await run(async () => {
        const memory = await find(id, {}, options.json);
        printResult(deps, options.json, { memory }, memoryDetailLines(memory));
      });
    });
}

function registerChangeCommands(program: Command, deps: CliDeps): void {
  const run = deps.run;
  const { refuse, find, operate } = memoryClient(deps);

  const editedContent = async (options: MemoryEditOptions): Promise<string | undefined> => {
    if (options.contentFile === undefined) return options.content;
    if (options.content !== undefined) deps.fail("Pass --content or --content-file, not both", 64);
    if (options.contentFile === "-") return deps.readStdin();
    try {
      return await readFile(options.contentFile, "utf8");
    } catch (error) {
      return deps.fail(`Could not read ${options.contentFile}: ${error instanceof Error ? error.message : String(error)}`, 64);
    }
  };

  /**
   * The store's own rules decide what a saved draft would look like, so the preview shows the topic it would be filed under and
   * refuses an invalid draft. A title already used in the topic is only refused on save.
   */
  const preview = (memory: MemoryEntry, draft: MemoryDraft, json: boolean | undefined): MemoryChanges => {
    try {
      return changesBetween(memory, draft);
    } catch (error) {
      if (error instanceof MemoryStoreError) return refuse(memory.memoryId, { edited: false }, error.code, error.message, json);
      throw error;
    }
  };

  const editMemory = async (id: string, options: MemoryEditOptions, content: string | undefined): Promise<void> => {
    const memory = await find(id, { edited: false }, options.json);
    const draft = mergedDraft(memory, options, content);
    if (!options.yes) {
      const changes = preview(memory, draft, options.json);
      const needsConfirmation = Object.keys(changes).length > 0;
      printResult(deps, options.json, { memoryId: id, edited: false, needsConfirmation, changes, memory }, needsConfirmation
        ? [`Would edit memory ${id} ${memoryLabel(memory)}`, ...changeLines(changes), "Run again with --yes to save it."]
        : `Memory ${id} already reads that way; nothing to change.`);
      return;
    }
    const event = await operate({ type: "saveMemory", memoryDraft: draft, memoryId: id });
    const saved = event.ok ? event.memory : undefined;
    if (options.json) printResult(deps, true, { ...(saved ? { previousMemoryId: id } : {}), memoryId: saved?.memoryId ?? id, edited: event.ok, ...event }, "");
    if (!saved) throw new PickyCliServerError(event.errorCode ?? "memory_edit_failed", event.errorMessage ?? `Could not edit memory ${id}`);
    if (!options.json) printResult(deps, false, {}, [`Edited memory ${memoryLabel(saved)}`, `previous id: ${id}`, `id: ${saved.memoryId}`]);
  };

  program
    .command("memory-edit <id>")
    .description("Change one memory; what you do not pass stays as it is. Without --yes it changes nothing and prints what it would change.")
    .option("--title <title>", "New title, one line")
    .option("--content <text>", "New content, replacing all of it")
    .option("--content-file <path>", "Read the new content from a file, or from standard input with -")
    .option("--topic <topic>", "File it under this topic")
    .addOption(new Option("--tier <tier>", "New importance").choices([...MEMORY_TIERS]))
    .option("--yes", "Save the change. Use only when the user asked for it")
    .option("--json", "Emit { schemaVersion: 1, memoryId, edited, ... } to stdout")
    .addHelpText("after", `
The id is made from the topic, title, and content, so changing one of them
gives the memory a new id. The result names both: previousMemoryId and
memoryId with --json.

Examples:
  $ picky memory-edit 0123456789ab --tier note
  $ picky memory-edit 0123456789ab --content-file - --yes < memory.md
`)
    .action(async (id: string, options: MemoryEditOptions) => {
      await run(async () => {
        const content = await editedContent(options);
        if (content === undefined && options.title === undefined && options.topic === undefined && options.tier === undefined) {
          deps.fail("Pass at least one of --title, --content, --content-file, --topic, or --tier", 64);
        }
        await editMemory(id, options, content);
      });
    });

  program
    .command("memory-remove <id>")
    .description("Delete one memory. Cannot be undone. Without --yes it deletes nothing and prints the memory it would delete.")
    .option("--yes", "Delete it. Use only when the user asked for it")
    .option("--json", "Emit { schemaVersion: 1, memoryId, removed, ... } to stdout")
    .action(async (id: string, options: { yes?: boolean; json?: boolean }) => {
      await run(async () => {
        if (!options.yes) {
          const memory = await find(id, { removed: false }, options.json);
          printResult(deps, options.json, { memoryId: id, removed: false, needsConfirmation: true, memory }, ["Would delete this memory:", ...memoryDetailLines(memory), "", "Run again with --yes to delete it."]);
          return;
        }
        const event = await operate({ type: "deleteMemory", memoryId: id });
        if (options.json) printResult(deps, true, { memoryId: id, removed: event.ok, ...event }, "");
        if (!event.ok) throw new PickyCliServerError(event.errorCode ?? "memory_remove_failed", event.errorMessage ?? `Could not delete memory ${id}`);
        if (!options.json) printResult(deps, false, {}, `Deleted memory ${id}.`);
      });
    });
}
