import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PROTOCOL_VERSION } from "./protocol.js";

const CONNECTION_INFO_FILE_NAME = "agentd-connection.json";

const PickyAgentdConnectionInfoSchema = z.object({
  protocolVersion: z.literal(PROTOCOL_VERSION),
  url: z.string().url(),
  /** The Host's session URL, when a Host started this primary. `url` keeps naming the primary. */
  hostUrl: z.string().url().optional(),
  token: z.string().min(1),
  port: z.number().int().positive(),
  pid: z.number().int().positive(),
  appSupportDir: z.string().min(1),
  defaultCwd: z.string().min(1),
  startedAt: z.string().datetime({ offset: true }),
});

type PickyAgentdConnectionInfo = z.infer<typeof PickyAgentdConnectionInfoSchema>;

export function connectionInfoPath(appSupportDir: string): string {
  return join(appSupportDir, CONNECTION_INFO_FILE_NAME);
}

export async function writeConnectionInfo(appSupportDir: string, info: PickyAgentdConnectionInfo): Promise<string> {
  const path = connectionInfoPath(appSupportDir);
  PickyAgentdConnectionInfoSchema.parse(info);
  await mkdir(dirname(path), { recursive: true });
  const tempPath = join(dirname(path), `.${CONNECTION_INFO_FILE_NAME}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`);
  await writeFile(tempPath, `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 });
  await chmod(tempPath, 0o600);
  await rename(tempPath, path);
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
 * Keeps `agentd-connection.json` current while the primary daemon runs: the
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
