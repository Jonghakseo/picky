/**
 * The review of each Pickle while no window shows it (PickyReviewDraftPersistence.swift, PickyReviewBranchPinPersistence.swift, and the
 * stores that PickyReviewWindowPresenter.swift keeps): unsent comments and the overall note survive a restart, the rest lasts as long as
 * this process.
 */
import { win32 } from "node:path";
import { z } from "zod";
import type { SavedReview } from "../page/protocol-documents";
import type { RecordStore } from "../stores";

const MAX_COMMENTS = 10_000;
const Text = z.string().max(1_000_000);
const Line = z.number().int().nonnegative();
export const SavedReviewSchema = z.object({
  comments: z.array(z.object({
    id: z.string().min(1).max(200),
    anchor: z.object({
      path: z.string().min(1).max(4_096), sourcePath: z.string().max(4_096).optional(), side: z.enum(["old", "new"]), startLine: Line, endLine: Line,
      revision: z.union([z.literal("workingTree"), z.object({ commit: z.string().min(1).max(200) })]),
    }),
    excerpt: Text, text: Text,
  })).max(MAX_COMMENTS),
  overallNote: Text,
});
const Pins = z.array(z.string());

/** One repository has one entry: Windows does not tell cases or slashes apart, and Git writes paths another way than the system does. */
export function repositoryKey(root: string): string {
  const isWindows = /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(root);
  return isWindows ? win32.normalize(root).replace(/(?<!:)\\$/, "").toLowerCase() : root.replace(/(?<=.)\/+$/, "");
}

export class Reviews {
  private readonly kept = new Map<string, Record<string, unknown>>();
  /** A window that closes still writes, after its Pickle went. */
  private readonly deleted = new Set<string>();

  constructor(private readonly store: RecordStore, private readonly pinStore: RecordStore) {}

  load(sessionId: string): { saved: SavedReview | null; kept: Record<string, unknown> | null } {
    return { saved: (SavedReviewSchema.safeParse(this.store.get(sessionId)).data as SavedReview | undefined) ?? null, kept: this.kept.get(sessionId) ?? null };
  }

  save(sessionId: string, review: SavedReview): void {
    if (this.deleted.has(sessionId)) return;
    const isEmpty = review.comments.length === 0 && review.overallNote.trim() === "";
    this.store.set(sessionId, isEmpty ? undefined : review);
  }

  keep(sessionId: string, view: Record<string, unknown>): void {
    if (!this.deleted.has(sessionId)) this.kept.set(sessionId, view);
  }

  isDeleted(sessionId: string): boolean {
    return this.deleted.has(sessionId);
  }

  forget(sessionId: string): void {
    this.deleted.add(sessionId);
    this.kept.delete(sessionId);
    this.store.set(sessionId, undefined);
  }

  /** The Host listed all its Pickles: reviews of the others are nobody's. */
  prune(isThere: (sessionId: string) => boolean): void {
    for (const sessionId of this.store.ids()) if (!isThere(sessionId)) this.store.set(sessionId, undefined);
  }

  pins(root: string): string[] {
    return Pins.safeParse(this.pinStore.get(repositoryKey(root))).data ?? [];
  }

  setPins(root: string, branches: readonly string[]): void {
    this.pinStore.set(repositoryKey(root), branches.length === 0 ? undefined : [...new Set(branches)]);
  }
}
