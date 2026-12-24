/**
 * Asks the worker for colors, newest request first, and keeps the answers by content. Viewers draw plain text until theirs
 * arrive. Port of `PickyReviewSyntaxService` (PickyReviewSyntax.swift).
 */
import { ContentHash } from "../model/hash";
import type { DiffHunk } from "../model/types";
import type { SyntaxLanguage } from "./languages";
import { spansByLine } from "./layout";
import type { ColorAnswer, ColorRequest } from "./protocol";
import type { SpansByLine, SyntaxSource } from "./spans";

/** `maximumCachedHunks`, `maximumCachedFiles`. */
const [CACHED_HUNKS, CACHED_FILES] = [4_000, 12];
/** Very long hunks are also bounded together: the Mac has no such limit, and 4,000 hunks of 800 lines are 300 MB of colors. */
const CACHED_LINES = 400_000;
/** Requests a fast scroll left behind. What is on screen asks again as it is drawn. */
const MAX_WAITING = 64;

type Content = DiffHunk["contentId"] | readonly string[];

/** A worker started on worker.js. */
export type ColorWorker = Pick<Worker, "postMessage" | "onmessage" | "terminate">;

interface Waiting {
  readonly key: string;
  readonly content: Content;
  readonly lineCount: number;
  request(id: number): ColorRequest;
}

/** Colors by content, the oldest dropped first. */
class ColorCache {
  private readonly entries = new Map<string, { spans: SpansByLine; lines: number }>();
  private lines = 0;

  constructor(private readonly limit: number) {}

  get(key: string): SpansByLine | undefined {
    return this.entries.get(key)?.spans;
  }

  set(key: string, spans: SpansByLine, lines: number): void {
    this.entries.set(key, { spans, lines });
    this.lines += lines;
    for (const [oldest, entry] of this.entries) {
      if (this.entries.size === 1 || (this.entries.size <= this.limit && this.lines <= CACHED_LINES)) return;
      this.entries.delete(oldest);
      this.lines -= entry.lines;
    }
  }

  clear(): void {
    this.entries.clear();
    this.lines = 0;
  }
}

export class SyntaxService implements SyntaxSource {
  private readonly hunks = new ColorCache(CACHED_HUNKS);
  private readonly files = new ColorCache(CACHED_FILES);
  private readonly fileKeys = new WeakMap<readonly string[], string>();
  private readonly listeners = new Set<(content: Content) => void>();
  private waiting: Waiting[] = [];
  private running?: { readonly id: number; readonly wanted: Waiting };
  private ids = 0;

  constructor(private readonly worker: ColorWorker) {
    worker.onmessage = ({ data }: MessageEvent<ColorAnswer>) => this.answered(data);
  }

  hunkSpans(hunk: DiffHunk, language: SyntaxLanguage): SpansByLine | undefined {
    const key = `${language}:${hunk.contentId}`;
    return this.hunks.get(key) ?? this.ask(key, hunk.contentId, hunk.lineCount, (id) => ({ id, language, lines: hunk.lines.map((line) => line.text), kinds: hunk.lines.map((line) => line.kind) }));
  }

  fileSpans(lines: readonly string[], language: SyntaxLanguage): SpansByLine | undefined {
    let content = this.fileKeys.get(lines);
    if (content === undefined) {
      const hash = new ContentHash();
      for (const line of lines) hash.add(line);
      this.fileKeys.set(lines, (content = hash.value()));
    }
    const key = `${language}:${content}`;
    return this.files.get(key) ?? this.ask(key, lines, lines.length, (id) => ({ id, language, lines }));
  }

  onReady(listener: (content: Content) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The window closed: colors and waiting work go. What runs now ends into an empty cache. */
  clear(): void {
    this.hunks.clear();
    this.files.clear();
    this.waiting = [];
  }

  dispose(): void {
    this.clear();
    this.worker.terminate();
  }

  private ask(key: string, content: Content, lineCount: number, request: Waiting["request"]): undefined {
    if (this.running?.wanted.key === key || this.waiting.at(-1)?.key === key) return undefined;
    // Asked again while it waits: it is on screen, so it goes to the front.
    this.waiting = [...this.waiting.filter((item) => item.key !== key).slice(1 - MAX_WAITING), { key, content, lineCount, request }];
    this.runNext();
    return undefined;
  }

  private runNext(): void {
    const wanted = this.running ? undefined : this.waiting.pop();
    if (!wanted) return;
    this.running = { id: (this.ids += 1), wanted };
    this.worker.postMessage(wanted.request(this.running.id) satisfies ColorRequest);
  }

  private answered({ id, spans }: ColorAnswer): void {
    if (this.running?.id !== id) return;
    const { key, content, lineCount } = this.running.wanted;
    this.running = undefined;
    (typeof content === "string" ? this.hunks : this.files).set(key, spansByLine(spans), lineCount);
    for (const listener of this.listeners) listener(content);
    this.runNext();
  }
}
