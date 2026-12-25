/**
 * The review window's questions to the Host's repository service, as the models the window shows. Port of
 * Picky/HUD/Review/PickyReviewHostLoader.swift. Every question after the probe names the repository by the probe's answer.
 */
import type { RepositoryDiffDocument } from "@src/domain/repository/unified-diff";
import { AnswerMemory, diffQuestion, fileQuestion, hasChanges, listingQuestion, type ShownContent } from "@ui/review/model/change-check";
import { sameDiff } from "@ui/review/model/diff";
import { contentFromDocument, diffFromDocument, isDocument, loadFailure, repositoryFromDocument, wireRevision, type FileDocument, type FilesDocument, type LoadFailure, type ProbeDocument, type ReviewBranch, type ReviewCommit } from "@ui/review/model/documents";
import type { WorkingTreeSummary } from "@ui/review/model/timeline";
import { sameScope, type FileContent, type FileListing, type ReviewDiff, type ReviewRepository, type ReviewScope, type Revision } from "@ui/review/model/types";
import type { ReviewTiming } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";

/** Nobody waits for the answer any more: something newer replaced the question, or the window closed. Nothing is said about it. */
export class ReadCancelled extends Error {}

export class ReadFailed extends Error {
  constructor(readonly failure: LoadFailure) {
    super(failure);
  }
}

const NO_FILES: FileListing = { paths: [], isTruncated: false };

/** Relative to nothing a page can name; the Host refuses it as well. */
const isAbsolute = (folder: string): boolean => /^(?:[\\/]|[A-Za-z]:[\\/])/.test(folder);

interface Asked<Document> {
  document: Document;
  fingerprint: string;
}
type Wire = { kind: string; [key: string]: unknown };

/** One sequence of questions, a load or a check: they end together and make one line in the log. */
export class ReadSequence {
  readonly signal: AbortSignal;
  private readonly controller = new AbortController();
  private readonly timings: ReviewTiming[] = [];
  private readonly started = performance.now();

  constructor(private readonly source: PageSource, private readonly sessionId: string, private readonly name: "load" | "check") {
    this.signal = this.controller.signal;
  }

  cancel(): void {
    this.controller.abort();
  }

  note(timing: ReviewTiming): void {
    this.timings.push(timing);
  }

  finished(changed?: boolean): void {
    const queries = this.timings.splice(0);
    if (queries.length > 0) void this.source.command("review.log", { sessionId: this.sessionId, sequence: this.name, totalMs: performance.now() - this.started, queries, ...(changed === undefined ? {} : { changed }) });
  }
}

export class ReviewReads {
  private readonly memory = new AnswerMemory();

  constructor(private readonly source: PageSource, private readonly sessionId: string) {}

  sequence(name: "load" | "check"): ReadSequence {
    return new ReadSequence(this.source, this.sessionId, name);
  }

  /** Undefined when there is no folder to read: none was given, or it is gone. */
  async probe(cwd: string, sequence: ReadSequence): Promise<ReviewRepository | undefined> {
    const folder = cwd.trim();
    if (!isAbsolute(folder)) return undefined;
    try {
      return repositoryFromDocument((await this.ask<ProbeDocument>(folder, { kind: "probe" }, sequence)).document);
    } catch (error) {
      if (error instanceof ReadFailed && error.failure === "folderMissing") return undefined;
      throw error;
    }
  }

  /** `shown` comes back when nothing in it changed: its rows stay, and a check knows it by its fingerprint. The same for a list and a file. */
  async diff(repository: ReviewRepository, scope: ReviewScope, sequence: ReadSequence, locale: string, shown?: ReviewDiff): Promise<ReviewDiff> {
    const { document, fingerprint } = await this.ask<RepositoryDiffDocument>(repository.root, diffQuery(repository, scope), sequence);
    const read = diffFromDocument(document, scope, locale);
    const diff = shown && sameScope(shown.scope, scope) && sameDiff(shown, read) ? shown : read;
    this.memory.remember("diff", diffQuestion(repository.root, scope), fingerprint, diff);
    return diff;
  }

  async commits(repository: ReviewRepository, branch: string | undefined, sequence: ReadSequence): Promise<readonly ReviewCommit[]> {
    return (await this.ask<{ commits: ReviewCommit[] }>(repository.root, { kind: "commits", ...named(branch), ...facts(repository) }, sequence)).document.commits;
  }

  /** An empty list when they cannot be read. */
  branches(repository: ReviewRepository, sequence: ReadSequence): Promise<readonly ReviewBranch[]> {
    return otherwise<readonly ReviewBranch[]>(this.ask<{ branches: ReviewBranch[] }>(repository.root, { kind: "branches", ...facts(repository) }, sequence).then(({ document }) => document.branches), []);
  }

  workingTree(repository: ReviewRepository, sequence: ReadSequence): Promise<WorkingTreeSummary | undefined> {
    return otherwise(this.ask<WorkingTreeSummary>(repository.root, { kind: "workingTreeSummary", ...facts(repository) }, sequence).then(({ document: { filesChanged, additions, deletions } }): WorkingTreeSummary => ({ filesChanged, additions, deletions })), undefined);
  }

  files(repository: ReviewRepository, revision: Revision, sequence: ReadSequence, shown?: FileListing): Promise<FileListing> {
    return otherwise(this.ask<FilesDocument>(repository.root, filesQuery(repository, revision), sequence).then(({ document, fingerprint }) => {
      const listing = kept<FileListing>({ paths: document.paths, isTruncated: document.isTruncated }, shown);
      this.memory.remember("listing", listingQuestion(repository.root, revision), fingerprint, listing);
      return listing;
    }), NO_FILES);
  }

  file(repository: ReviewRepository, path: string, revision: Revision, sequence: ReadSequence, shown?: FileContent): Promise<FileContent> {
    return otherwise<FileContent>(this.ask<FileDocument>(repository.root, fileQuery(repository, path, revision), sequence).then(({ document, fingerprint }) => {
      const content = kept(contentFromDocument(document), shown);
      this.memory.remember("file", fileQuestion(repository.root, path, revision), fingerprint, content);
      return content;
    }), { state: "unreadable" });
  }

  /** Whether a refresh would show something else. Of the large answers only the fingerprint comes over, where the window shows the last one. */
  async hasChanges(shown: ShownContent, cwd: string, sequence: ReadSequence, locale: string): Promise<boolean> {
    const { root } = shown.repository;
    const differs = async (known: string | undefined, query: Wire, whole: () => Promise<boolean>): Promise<boolean> => (known === undefined ? whole() : (await this.fingerprint(root, query, sequence)) !== known);
    const changed = await hasChanges(shown, {
      probe: () => this.probe(cwd, sequence),
      commitHashes: async (branch) => (await this.ask<{ hashes: string[] }>(root, { kind: "commitHashes", ...named(branch), ...facts(shown.repository) }, sequence)).document.hashes,
      diffChanged: (diff) => differs(this.memory.fingerprint("diff", diffQuestion(root, diff.scope), diff), diffQuery(shown.repository, diff.scope), async () => await this.diff(shown.repository, diff.scope, sequence, locale, diff) !== diff),
      listingChanged: (listing, revision) => differs(this.memory.fingerprint("listing", listingQuestion(root, revision), listing), filesQuery(shown.repository, revision), async () => await this.files(shown.repository, revision, sequence, listing) !== listing),
      fileChanged: ({ path, content }, revision) => differs(this.memory.fingerprint("file", fileQuestion(root, path, revision), content), fileQuery(shown.repository, path, revision), async () => await this.file(shown.repository, path, revision, sequence, content) !== content),
    });
    // A check that was stopped found nothing out: its questions failed because of that.
    if (sequence.signal.aborted) throw new ReadCancelled();
    return changed;
  }

  release(): void {
    this.memory.clear();
  }

  private async ask<Document>(cwd: string, query: Wire, sequence: ReadSequence): Promise<Asked<Document>> {
    const started = performance.now();
    const outcome = await this.source.command("repository.query", { cwd, query }, sequence.signal);
    const ms = performance.now() - started;
    if (!outcome.ok) throw this.failed(query.kind, outcome.error.code, sequence);
    const { document, fingerprint, bytes } = outcome.value;
    const error = (document as { error?: { code?: unknown } } | null)?.error;
    const isReadable = typeof error?.code === "string" || (!error && isDocument(query.kind, document));
    sequence.note({ name: query.kind, ms, bytes, ...(isReadable ? (error ? { failure: error.code as string } : {}) : { failure: "unreadable" }) });
    if (!isReadable) throw new ReadFailed("unreadableAnswer");
    if (error) throw new ReadFailed(loadFailure(error.code as string));
    return { document: document as Document, fingerprint };
  }

  private async fingerprint(cwd: string, query: Wire, sequence: ReadSequence): Promise<string> {
    const started = performance.now();
    const outcome = await this.source.command("repository.fingerprint", { cwd, query }, sequence.signal);
    const name = `${query.kind}.fingerprint`;
    if (!outcome.ok) throw this.failed(name, outcome.error.code, sequence);
    sequence.note({ name, ms: performance.now() - started, bytes: 0 });
    return outcome.value.fingerprint;
  }

  /** The question itself was not answered: refused, no connection, no answer in time. No code of ours reaches the reader. */
  private failed(name: string, code: string, sequence: ReadSequence): Error {
    if (code === "cancelled" || sequence.signal.aborted) return new ReadCancelled();
    sequence.note({ name, ms: 0, bytes: 0, failure: code });
    // It came, and is no JSON.
    return new ReadFailed(code === "unreadable" ? "unreadableAnswer" : "hostUnavailable");
  }
}

const facts = ({ isGitRepository, baseRef, baseCommit }: ReviewRepository) => ({ repository: { isGitRepository, ...(baseRef === undefined ? {} : { baseRef }), ...(baseCommit === undefined ? {} : { baseCommit }) } });
const named = (branch: string | undefined): { branch?: string } => (branch === undefined ? {} : { branch });
const at = (revision: Revision) => { const wire = wireRevision(revision); return wire ? { revision: wire } : {}; };
const diffQuery = (repository: ReviewRepository, scope: ReviewScope): Wire => ({ kind: "diff", scope, ...facts(repository) });
const filesQuery = (repository: ReviewRepository, revision: Revision): Wire => ({ kind: "files", ...at(revision), ...facts(repository) });
const fileQuery = (repository: ReviewRepository, path: string, revision: Revision): Wire => ({ kind: "file", path, ...at(revision), ...facts(repository) });
export const kept = <Value>(read: Value, shown: Value | undefined): Value => (shown !== undefined && JSON.stringify(shown) === JSON.stringify(read) ? shown : read);

/** `value` when the answer says that it cannot be read. A question nobody waits for stays one. */
async function otherwise<Value>(read: Promise<Value>, value: Value): Promise<Value> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof ReadCancelled) throw error;
    return value;
  }
}
