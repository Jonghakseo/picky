import path from "node:path";
import type { LogField } from "../../local-log.js";
import { KeyedSerialQueue } from "../../domain/keyed-serial-queue.js";
import { createMissingFolder, runTime, type CreateFolderFailure, type CronJobRecord, type CronJobsReader } from "./cron-jobs-reader.js";
import type { CronJobInfo, CronJobsCommand, CronJobsErrorCode, CronJobsResult, CronJobsSnapshot } from "./cron-jobs-protocol.js";
import type { PiSessionOwners } from "./pi-session-owners.js";

/** One session connection that registered `cronJobs`. */
export interface CronJobsClient {
  sendCronJobsSnapshot(snapshot: CronJobsSnapshot, commandId?: string): void;
  sendCronJobsResult(commandId: string, result: CronJobsResult): void;
  ackCronJobsCommand(commandId: string): void;
  failCronJobsCommand(commandId: string, code: CronJobsErrorCode, message: string): void;
}

export interface CronJobsServiceOptions {
  reader: CronJobsReader;
  owners: Pick<PiSessionOwners, "lookup">;
  scheduler: CronJobsSnapshot["scheduler"];
  /** How often the files are looked at while a client is connected. The Mac app does so every 10 s. */
  pollMs?: number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

const POLL_MS = 5_000;
const FOLDER_ERROR: Record<CreateFolderFailure, CronJobsErrorCode> = { notMissing: "cronJobFolderNotMissing", isFile: "cronJobFolderIsFile", failed: "cronJobFolderFailed" };

/** Reads Cron's files for the clients and tells them when what they show changed. Looks at the files only while somebody is connected. */
export class CronJobsService {
  private readonly clients = new Set<CronJobsClient>();
  private readonly queue = new KeyedSerialQueue();
  private jobs: CronJobRecord[] = [];
  private snapshot: CronJobsSnapshot | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly options: CronJobsServiceOptions) {}

  attach(client: CronJobsClient): void {
    if (this.clients.has(client)) return;
    void this.run(async () => {
      await this.read();
      this.clients.add(client);
      this.watch();
      client.sendCronJobsSnapshot(this.snapshot!);
    });
  }

  detach(client: CronJobsClient): void {
    // Behind an `attach` that still reads, which would add the client again.
    void this.run(async () => {
      this.clients.delete(client);
      if (this.clients.size === 0) this.stop();
    });
  }

  /** The scheduler, or anyone else in this process, changed the files. */
  changed(): void {
    if (this.clients.size > 0) void this.run(() => this.publish());
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  handle(client: CronJobsClient, command: CronJobsCommand): Promise<void> {
    return this.run(() => this.answer(client, command).catch((error: unknown) => {
      // A command without an answer would hold its page up until the time limit.
      client.failCronJobsCommand(command.id, "cronJobsFailed", "The scheduled jobs could not be read.");
      throw error;
    }));
  }

  private async answer(client: CronJobsClient, command: CronJobsCommand): Promise<void> {
    await this.publish(command.type === "refreshCronJobs" ? client : undefined);
    if (command.type === "refreshCronJobs") {
      client.sendCronJobsSnapshot(this.snapshot!, command.id);
      return client.ackCronJobsCommand(command.id);
    }
    if (command.type === "readCronRuns") {
      const runs = await this.options.reader.readRuns(this.jobs, Date.parse(command.start), Date.parse(command.end));
      const jobs = [...runs].map(([id, { executions, truncated }]) => ({ id, executions, historyTruncated: truncated }));
      client.sendCronJobsResult(command.id, { kind: "runs", jobs: jobs.filter((job) => job.executions.length > 0 || job.historyTruncated) });
      return client.ackCronJobsCommand(command.id);
    }
    const job = this.jobs.find((candidate) => candidate.id === command.cronJobId);
    if (!job) return client.failCronJobsCommand(command.id, "cronJobNotFound", `No Cron job "${command.cronJobId}"`);
    if (command.type === "readCronJobInstructions") {
      const { instructions, isHistorical } = await this.options.reader.readInstructions(job, command.runAt === undefined ? undefined : Date.parse(command.runAt));
      client.sendCronJobsResult(command.id, { kind: "instructions", ...instructions, isHistorical });
      return client.ackCronJobsCommand(command.id);
    }
    const problem = await createMissingFolder(job);
    if (problem) return client.failCronJobsCommand(command.id, FOLDER_ERROR[problem.failure], problem.message);
    await this.publish();
    client.ackCronJobsCommand(command.id);
  }

  private watch(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.changed(), this.options.pollMs ?? POLL_MS);
    this.timer.unref?.();
  }

  /** Reads, and sends the snapshot to everyone when it is another one. `except` gets its own copy from the caller. */
  private async publish(except?: CronJobsClient): Promise<void> {
    const before = JSON.stringify(this.snapshot);
    await this.read();
    if (JSON.stringify(this.snapshot) === before) return;
    for (const client of [...this.clients]) if (client !== except) client.sendCronJobsSnapshot(this.snapshot!);
  }

  private async read(): Promise<void> {
    const reading = await this.options.reader.read();
    if (reading.state === "jobs") this.jobs = reading.jobs;
    // A file caught in the middle of a write, or held by another program: what was read before still counts.
    else if (reading.state !== "malformed" && reading.state !== "unreadable") this.jobs = [];
    this.snapshot = {
      state: reading.state, ...(reading.state === "unsupportedVersion" ? { version: reading.version } : {}),
      cronDir: this.options.reader.cronDir, scheduler: this.options.scheduler, jobs: await this.describe(this.jobs),
    };
  }

  private async describe(jobs: readonly CronJobRecord[]): Promise<CronJobInfo[]> {
    const ownerOf = jobs.some((job) => job.session) ? await this.options.owners.lookup() : undefined;
    return jobs.map(({ session, lastRunLog, lastRunPromptFile: _prompt, nextRunAt, lastRunAt, completedAt, createdAt, ...job }) => {
      const owner = session && ownerOf?.(session);
      return {
        ...job, ...isoTimes({ nextRunAt, lastRunAt, completedAt, createdAt, lastRunStartedAt: lastRunLog === undefined ? undefined : runTime(path.basename(lastRunLog)) }),
        ...(session ? { session: { ...session, ...(owner?.kind === "pickle" ? { pickleSessionId: owner.sessionId } : {}) } } : {}),
      };
    });
  }

  private run(work: () => Promise<void>): Promise<void> {
    return this.queue.run("cron", work).catch((error: unknown) => this.options.log?.("cron jobs service failed", { error: error instanceof Error ? error.message : String(error) }));
  }
}

function isoTimes(times: Record<string, number | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(times).flatMap(([name, time]) => (time === undefined ? [] : [[name, new Date(time).toISOString()]])));
}
