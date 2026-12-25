/**
 * What a Groq run has finished, kept between attempts so that no audio is sent or billed twice (`PickyGroqTranscriptionProgress`,
 * `PickyGroqProgressStore`): one file per run under `Meetings/transcription-progress`, named and written as the Mac app does.
 */
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "@src/platform/atomic-file";
import { errorMessage, type Log } from "../log";
import type { Chunk } from "./chunk-planner";

const ProgressSchema = z.object({
  model: z.string(),
  /** The planned pieces as `start-end` seconds. Progress of another plan belongs to other audio. */
  plan: z.array(z.string()),
  finishedChunks: z.number().int().nonnegative(),
  sentSeconds: z.number(),
  segments: z.array(z.object({ startMs: z.number(), endMs: z.number(), text: z.string(), suspect: z.boolean() })),
});
export type GroqProgress = z.infer<typeof ProgressSchema>;

export const planSignature = (chunks: readonly Chunk[]): string[] => chunks.map(({ start, end }) => `${start.toFixed(1)}-${end.toFixed(1)}`);

const lastLineEnd = ({ segments }: GroqProgress): number => segments.reduce((latest, { endMs }) => Math.max(latest, endMs), 0);

/** Where the finished pieces end in the recording, which is where another recognizer goes on. */
export function finishedThroughMs(progress: GroqProgress): number {
  if (progress.finishedChunks === 0) return 0;
  const end = /-(\d+(?:\.\d+)?)$/.exec(progress.plan[progress.finishedChunks - 1] ?? "")?.[1];
  return end === undefined ? lastLineEnd(progress) : Math.round(Number(end) * 1_000);
}

export class GroqProgressStore {
  constructor(private readonly directory: string, private readonly log: Log) {}

  static in(supportDir: string, log: Log): GroqProgressStore {
    return new GroqProgressStore(join(supportDir, "Meetings", "transcription-progress"), log);
  }

  /** Whatever its plan: the caller only wants what is done. */
  async read(runId: string): Promise<GroqProgress | undefined> {
    try {
      return ProgressSchema.parse(JSON.parse(await readFile(this.file(runId), "utf8")));
    } catch {
      return undefined;
    }
  }

  /** Only what the same model finished of the same pieces. */
  async resume(runId: string, model: string, plan: readonly string[]): Promise<GroqProgress | undefined> {
    const progress = await this.read(runId);
    return progress?.model === model && progress.plan.join() === plan.join() ? progress : undefined;
  }

  /** How much of the recording is written, for "first N min done"; undefined before a piece is finished. */
  async finishedMs(runId: string): Promise<number | undefined> {
    const progress = await this.read(runId);
    return progress && progress.finishedChunks > 0 && progress.segments.length > 0 ? lastLineEnd(progress) : undefined;
  }

  async save(runId: string, progress: GroqProgress): Promise<void> {
    const file = this.file(runId);
    try {
      await mkdir(this.directory, { recursive: true });
      await writeFileAtomic(file, JSON.stringify(progress), { temporaryPath: `${file}.${process.pid}.tmp` });
    } catch (error) {
      this.log("meeting transcription progress could not be saved", { runId, error: errorMessage(error) });
    }
  }

  async clear(runId: string): Promise<void> {
    await rm(this.file(runId), { force: true }).catch(() => undefined);
  }

  private file(runId: string): string {
    return join(this.directory, `groq-${runId.replace(/[^\p{L}\p{N}_-]/gu, "_")}.json`);
  }
}
