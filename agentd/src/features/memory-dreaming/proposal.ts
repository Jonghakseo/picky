import { z } from "zod";
import { sanitizeTopic, type MemoryDraft, type MemoryEntry, type MemorySnapshot } from "../memory/memory-store.js";
import { DREAM_CHANGE_KINDS, DREAM_PRINCIPLES, MAX_PROPOSED_CHANGES, REDACTED, lockAgainst, type DreamChangeKind, type DreamPrinciple } from "./principles.js";

export interface CandidateChange {
  kind: DreamChangeKind;
  principle: DreamPrinciple;
  title: string;
  reason: string;
  evidence: string;
  removes: MemoryEntry[];
  adds: MemoryDraft[];
}

const ModelMemorySchema = z.object({
  scope: z.enum(["user", "project"]),
  projectId: z.string().nullable().optional(),
  topic: z.string(),
  title: z.string(),
  content: z.string(),
  tier: z.enum(["profile", "log", "note"]),
});

const ModelChangeSchema = z.object({
  kind: z.enum(DREAM_CHANGE_KINDS),
  principle: z.enum(DREAM_PRINCIPLES),
  removeIds: z.array(z.string()).default([]),
  memory: ModelMemorySchema.nullable().optional(),
  title: z.string().min(1).max(200),
  reason: z.string().max(500).default(""),
  evidence: z.string().max(500).default(""),
});

/** The JSON object in a model reply, tolerating a code fence or prose around it. */
function extractJson(response: string): unknown {
  const start = response.indexOf("{");
  const end = response.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("The model reply has no JSON object.");
  return JSON.parse(response.slice(start, end + 1));
}

/**
 * Parses the model's reply into changes that name existing memories and write
 * valid ones. A change the model got wrong is dropped, not repaired: a missing
 * id, a kind whose shape does not match, a memory id another change already
 * claims, an invalid draft, a draft that would bring back a redacted value, or a
 * change one of its memories is locked against (`onLocked` is told of each).
 * Throws only when the reply is not the expected JSON at all.
 */
export function parseProposedChanges(response: string, snapshot: MemorySnapshot, onLocked?: () => void): CandidateChange[] {
  const root = z.object({ changes: z.array(z.unknown()) }).parse(extractJson(response));
  const byId = new Map(snapshot.entries.map((entry) => [entry.memoryId, entry]));
  const knownProjects = new Set(snapshot.projects.map((project) => project.projectId));
  const claimed = new Set<string>();
  const changes: CandidateChange[] = [];

  for (const raw of root.changes) {
    if (changes.length >= MAX_PROPOSED_CHANGES) break;
    const parsed = ModelChangeSchema.safeParse(raw);
    if (!parsed.success) continue;
    const change = parsed.data;
    const removeIds = [...new Set(change.removeIds)];
    if (removeIds.some((id) => !byId.has(id) || claimed.has(id))) continue;
    const removes = removeIds.map((id) => byId.get(id)!);
    if (!shapeMatches(change.kind, removes.length, Boolean(change.memory))) continue;
    if (change.principle === "secret") continue; // Secrets are handled locally, never from the model's reply.
    // The model may only call a memory unused when the access records do, and only to delete it.
    if (change.principle === "unused" && (change.kind !== "delete" || removes.some((entry) => entry.cleanup?.reason !== "unused"))) continue;

    let adds: MemoryDraft[] = [];
    if (change.memory) {
      const draft = validDraft(change.memory, removes, knownProjects);
      if (!draft) continue;
      adds = [draft];
    }
    // The user's lock is kept here and not left to the model. A locked change claims nothing, so another change
    // to the same memory that the lock allows is still read.
    if (lockAgainst(removes, adds[0])) {
      onLocked?.();
      continue;
    }
    for (const id of removeIds) claimed.add(id);
    changes.push({
      kind: change.kind,
      principle: change.principle,
      title: singleLine(change.title),
      reason: change.reason.trim(),
      evidence: change.evidence.trim(),
      removes,
      adds,
    });
  }
  return changes;
}

function shapeMatches(kind: DreamChangeKind, removeCount: number, hasMemory: boolean): boolean {
  switch (kind) {
    case "merge": return removeCount >= 2 && hasMemory;
    case "update": case "move": case "redact": return removeCount === 1 && hasMemory;
    case "delete": return removeCount >= 1 && !hasMemory;
    case "add": return removeCount === 0 && hasMemory;
  }
}

function validDraft(memory: z.infer<typeof ModelMemorySchema>, removes: readonly MemoryEntry[], knownProjects: ReadonlySet<string>): MemoryDraft | undefined {
  const title = singleLine(memory.title);
  const content = memory.content.trim();
  if (!title || title.length > 200 || !content) return undefined;
  let topic: string;
  try {
    topic = sanitizeTopic(memory.topic.trim() || "general");
  } catch {
    return undefined;
  }
  if (topic === "memory") return undefined;
  let projectId: string | null = null;
  if (memory.scope === "project") {
    projectId = memory.projectId?.trim() ?? "";
    // A project the snapshot knows, or the project of a memory this change replaces.
    if (!knownProjects.has(projectId) && !removes.some((entry) => entry.projectId === projectId)) return undefined;
  }
  // The model saw `[redacted]` in place of a secret. Writing it back would be fine, but a draft that keeps the
  // marker where the original had real text would lose that text, so such a draft is not trusted.
  if ((title.includes(REDACTED) || content.includes(REDACTED)) && !removes.some((entry) => entry.content.includes(REDACTED) || entry.title.includes(REDACTED))) {
    return undefined;
  }
  return { scope: memory.scope, projectId, topic, title, content, tier: memory.tier };
}

function singleLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
