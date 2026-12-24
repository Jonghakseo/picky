import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { renameWithRetry } from "./platform/atomic-file.js";
import { keepDirectoryPrivate } from "./platform/private-directory.js";
import { PROTOCOL_VERSION } from "./protocol-base.js";

const CONNECTION_INFO_FILE_NAME = "agentd-connection.json";

const PickyAgentdConnectionInfoSchema = z.object({
  protocolVersion: z.literal(PROTOCOL_VERSION),
  /** The endpoint every client connects to: the Host's session endpoint, or the primary itself when no Host started it. */
  url: z.string().url(),
  /**
   * The primary's own HTTP base (`http://127.0.0.1:<port>`), for the Edge Read Aloud routes only the primary serves: the Host answers
   * plain HTTP with 426. Absent when `url` is the primary.
   */
  primaryHttpUrl: z.string().url().optional(),
  token: z.string().min(1),
  port: z.number().int().positive(),
  pid: z.number().int().positive(),
  appSupportDir: z.string().min(1),
  defaultCwd: z.string().min(1),
  startedAt: z.string().datetime({ offset: true }),
  /** The version of the app that started the Host (`PICKY_APP_VERSION`), for `picky status`. Absent when nothing passed one. */
  appVersion: z.string().min(1).max(100).optional(),
  /** The Host's build (`host/lifetime.ts`). A client of another build talks to it through the fixed lifecycle commands only. Absent for a primary no Host started. */
  hostBuildId: z.string().min(1).max(200).optional(),
  /** How the Host lives: `app` (ends with the app) or `background`. */
  hostLifetime: z.enum(["app", "background"]).optional(),
  /** New for every Host process: a client that saw another one knows the Host restarted. */
  hostRunId: z.string().min(1).optional(),
});

export type PickyAgentdConnectionInfo = z.infer<typeof PickyAgentdConnectionInfoSchema>;

export function connectionInfoPath(appSupportDir: string): string {
  return join(appSupportDir, CONNECTION_INFO_FILE_NAME);
}

export async function writeConnectionInfo(appSupportDir: string, info: PickyAgentdConnectionInfo): Promise<string> {
  const path = connectionInfoPath(appSupportDir);
  PickyAgentdConnectionInfoSchema.parse(info);
  await mkdir(dirname(path), { recursive: true });
  // The daemon still has to be reachable when the folder's access list cannot be changed.
  await keepDirectoryPrivate(dirname(path)).catch((error: unknown) => {
    console.warn(`Could not make the Picky support folder private: ${error instanceof Error ? error.message : String(error)}`);
  });
  const tempPath = join(dirname(path), `.${CONNECTION_INFO_FILE_NAME}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`);
  await writeFile(tempPath, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
  await chmod(tempPath, 0o600);
  await renameWithRetry(tempPath, path);
  await chmod(path, 0o600);
  return path;
}

export async function readConnectionInfo(appSupportDir: string): Promise<PickyAgentdConnectionInfo> {
  return PickyAgentdConnectionInfoSchema.parse(JSON.parse(await readFile(connectionInfoPath(appSupportDir), "utf8")));
}

export async function removeConnectionInfo(appSupportDir: string): Promise<void> {
  await rm(connectionInfoPath(appSupportDir), { force: true });
}

/**
 * Keeps `agentd-connection.json` current while its writer runs (the Host, or a primary no Host started): the
 * default folder in it can change after startup. Writes run one at a time and
 * each reads the latest values, so the file ends with the newest ones. Once
 * `remove` starts, nothing writes the file again, so a late change cannot
 * recreate it for a daemon that has stopped.
 */
export class ConnectionInfoPublisher {
  private queue: Promise<unknown> = Promise.resolve();
  private removed = false;

  constructor(private readonly appSupportDir: string, private readonly current: () => PickyAgentdConnectionInfo) {}

  /** Resolves to the file's path, or undefined once the file was removed. */
  publish(): Promise<string | undefined> {
    return this.enqueue(async () => (this.removed ? undefined : writeConnectionInfo(this.appSupportDir, this.current())));
  }

  remove(): Promise<void> {
    this.removed = true;
    return this.enqueue(() => removeConnectionInfo(this.appSupportDir));
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
