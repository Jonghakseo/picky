/** The memory list, its filters, and words about one memory (`PickyMemoryPresentation`, `PickyMemoryUsagePresentation`). */
import type { EventEnvelope } from "@src/protocol";
import { t } from "../../../i18n";
import { DOT, abbreviated, dayText, naturalOrder } from "../../plugins/shared/text";

export type MemorySnapshot = NonNullable<Extract<EventEnvelope, { type: "memoryList" }>["snapshot"]>;
export type MemoryEntry = MemorySnapshot["entries"][number];
export type MemoryProject = MemorySnapshot["projects"][number];
export type MemoryLocks = NonNullable<MemoryEntry["locks"]>;
export type LockKind = keyof MemoryLocks;
export type MemoryTier = MemoryEntry["tier"];
export type MemoryDraft = Pick<MemoryEntry, "scope" | "projectId" | "topic" | "title" | "content" | "tier">;

/** In the order they are recalled. */
export const MEMORY_TIERS: readonly MemoryTier[] = ["profile", "log", "note"];
export const memoryTierTitle = (tier: MemoryTier): string => ({ profile: t("hub.memory.tier.profile"), log: t("hub.memory.tier.log"), note: t("hub.memory.tier.note") })[tier];

/** `all`, `user`, or `project:<id>`: one value for a menu. */
export type ScopeFilter = "all" | "user" | `project:${string}`;
export interface MemoryFilter {
  query: string;
  scope: ScopeFilter;
  tier?: MemoryTier;
}
export const NO_FILTER: MemoryFilter = { query: "", scope: "all" };
const scopeKey = ({ scope, projectId }: Pick<MemoryEntry, "scope" | "projectId">): ScopeFilter => (scope === "user" ? "user" : `project:${projectId ?? ""}`);
export const filteredProject = ({ scope }: MemoryFilter): string | undefined => (scope.startsWith("project:") ? scope.slice("project:".length) : undefined);
/** A project that is gone would leave the list empty for no reason. */
export const validFilter = (filter: MemoryFilter, { projects }: MemorySnapshot): MemoryFilter => {
  const project = filteredProject(filter);
  return project === undefined || projects.some(({ projectId }) => projectId === project) ? filter : { ...filter, scope: "all" };
};

export interface MemoryGroup {
  id: ScopeFilter;
  /** Absent for the shared ones. */
  project?: MemoryProject;
  entries: MemoryEntry[];
}

/** Shared first, then the projects by name; inside, by importance and then as the files have them. Every word has to be there. */
export function memoryGroups({ entries, projects }: MemorySnapshot, { query, scope, tier }: MemoryFilter): MemoryGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = entries.filter((entry) => {
    if ((tier && entry.tier !== tier) || (scope !== "all" && scopeKey(entry) !== scope)) return false;
    const text = `${entry.title}\n${entry.content}\n${entry.topic}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const group = (id: ScopeFilter, project?: MemoryProject): MemoryGroup => ({ id, project, entries: shown.filter((entry) => scopeKey(entry) === id).sort((one, other) => MEMORY_TIERS.indexOf(one.tier) - MEMORY_TIERS.indexOf(other.tier)) });
  return [group("user"), ...[...projects].sort((one, other) => naturalOrder(one.displayName, other.displayName)).map((project) => group(`project:${project.projectId}`, project))].filter((candidate) => candidate.entries.length > 0);
}

export function scopeOptions({ entries, projects }: MemorySnapshot = { baseDir: "", entries: [], projects: [], readErrors: [] }): { value: ScopeFilter; title: string }[] {
  const count = (scope: ScopeFilter): number => entries.filter((entry) => scopeKey(entry) === scope).length;
  return [
    { value: "all", title: t("hub.memory.filter.scope.all", entries.length) }, { value: "user", title: t("hub.memory.filter.scope.option", t("hub.memory.scope.user"), count("user")) },
    ...projects.map(({ projectId, displayName }): { value: ScopeFilter; title: string } => ({ value: `project:${projectId}`, title: t("hub.memory.filter.scope.option", displayName, count(`project:${projectId}`)) })),
  ];
}
export const projectName = (projects: readonly MemoryProject[], id: string | null | undefined): string => (id == null ? t("hub.memory.scope.user") : (projects.find(({ projectId }) => projectId === id)?.displayName ?? id));

/** "Saved Nov 1, 2026 · Reads: 3, last Nov 9, 2026", from what is known. */
export function usageLine({ usage }: MemoryEntry): string | undefined {
  if (!usage) return undefined;
  const { savedAt, savedAtApprox, lastRecalledAt, recallCount, trackedSince } = usage;
  const saved = savedAt && (savedAtApprox ? t("hub.memory.usage.savedApprox", dayText(savedAt)) : t("hub.memory.usage.saved", dayText(savedAt)));
  // Reads from before the counting are unknown, so it names the day the counting began.
  const read = lastRecalledAt && recallCount > 0 ? t("hub.memory.usage.recalled", recallCount, dayText(lastRecalledAt)) : trackedSince && t("hub.memory.usage.neverRecalled", dayText(trackedSince));
  return [saved, read].filter(Boolean).join(DOT) || undefined;
}

export const memoryPath = ({ scope, projectId, topic }: MemoryEntry, baseDir: string, home?: string): string => abbreviated(`${baseDir}/${scope === "project" ? `projects/${projectId ?? ""}` : "user"}/${topic}.md`, home);

export const LOCK_KINDS: readonly LockKind[] = ["move", "edit", "delete"];
export const NO_LOCKS: MemoryLocks = { move: false, edit: false, delete: false };
export const lockTitle = (kind: LockKind): string => ({ move: t("hub.memory.locks.move"), edit: t("hub.memory.locks.edit"), delete: t("hub.memory.locks.delete") })[kind];
export const lockDetail = (kind: LockKind): string => ({ move: t("hub.memory.locks.move.detail"), edit: t("hub.memory.locks.edit.detail"), delete: t("hub.memory.locks.delete.detail") })[kind];
export const isLocked = ({ locks }: MemoryEntry): boolean => locks !== undefined && LOCK_KINDS.some((kind) => locks[kind]);
export const lockSummary = ({ locks = NO_LOCKS }: MemoryEntry): string | undefined => LOCK_KINDS.filter((kind) => locks[kind]).map(lockTitle).join(DOT) || undefined;

/** A new one starts where the list is filtered to, and as Core. */
export const newDraft = (filter: MemoryFilter): MemoryDraft => {
  const project = filteredProject(filter);
  return { scope: project === undefined ? "user" : "project", projectId: project ?? null, topic: "general", title: "", content: "", tier: "profile" };
};
export const draftOf = ({ scope, projectId, topic, title, content, tier }: MemoryEntry): MemoryDraft => ({ scope, projectId, topic, title, content, tier });
export const canSaveDraft = ({ title, content }: MemoryDraft): boolean => title.trim() !== "" && content.trim() !== "";
export function draftScopes(projects: readonly MemoryProject[], { scope, projectId }: MemoryDraft): { value: string; title: string }[] {
  // A memory of a project that is no longer listed keeps its place.
  const own = scope === "project" && projectId && !projects.some((project) => project.projectId === projectId) ? [{ projectId, displayName: projectId }] : [];
  return [{ value: "", title: t("hub.memory.editor.scope.user") }, ...[...projects, ...own].map((project) => ({ value: project.projectId, title: t("hub.memory.editor.scope.project", project.displayName) }))];
}
