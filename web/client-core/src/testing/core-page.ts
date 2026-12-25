/** client-core on a scripted Host with one page in this process. Importing it ends what a test started after each test. */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { connectInProcess, type InProcessPage } from "../bridge/in-process";
import { ClientCore, type ClientCoreOptions } from "../client-core";
import type { CommandArgs, CommandName, CommandValue, SessionView, Topic, TopicState } from "../page/protocol";
import { FakeHost, until } from "./fake-host";

export const FAST = { startupRetryMs: 5, retryMs: 5, maxRetryMs: 20, maxAbsentRetryMs: 5, commandTimeoutMs: 300, stepTimeoutMs: 300, registrationIdleMs: 300, sessionCommandMs: 300, recoveryDeadlineMs: 150 };
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Runs after the test, the last one asked for first: what a core uses is asked for before the core starts, so it goes after the core stopped. */
export function atEnd(cleanup: () => Promise<void> | void): void {
  cleanups.push(cleanup);
}

/** A folder of the test's own. Windows deletes no file that is open, so it goes only once the cores that were started after it have stopped. */
export async function testFolder(prefix: string): Promise<string> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  atEnd(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return folder;
}

export async function fakeHost(): Promise<FakeHost> {
  const host = await FakeHost.start();
  cleanups.push(() => host.stop());
  return host;
}

export function startCore(host: FakeHost, options: Partial<ClientCoreOptions> = {}): InProcessPage & { core: ClientCore } {
  const core = new ClientCore({ supportDir: host.supportDir, timing: FAST, verifyHost: async () => true, ...options });
  cleanups.push(() => core.stop());
  const page = connectInProcess(core);
  for (const topic of ["connection", "dock", "ui", "main", "settings"] as const) page.client.subscribe(topic, () => {});
  core.start();
  return { ...page, core };
}

export function state<T extends Topic>(page: InProcessPage, topic: T): TopicState<T> {
  const held = page.client.state(topic);
  if (held === undefined) throw new Error(`${topic} has no state yet`);
  return held;
}

export const listed = (page: InProcessPage) => until("the Host listed its sessions", () => page.client.state("connection")?.sessions === "complete" && state(page, "connection").status === "connected");
/** Everything the Host sent so far has reached the page: the Host's answer comes after it, and the result after the changes. */
export const settled = (page: InProcessPage) => page.client.command("alarm.dismiss", { alarmId: "none" });
export const rowIds = (page: InProcessPage) => Object.keys(state(page, "dock").rows).sort();
export const status = (page: InProcessPage) => page.client.state("connection")?.status;

export function openSession(page: InProcessPage, sessionId: string): () => SessionView {
  page.client.subscribe(`session/${sessionId}`, () => {});
  return () => {
    const held = state(page, `session/${sessionId}`);
    if (held.availability !== "ready") throw new Error(`${sessionId} is ${held.availability}`);
    return held.session;
  };
}

/** The value of a command that has to succeed. */
export async function run<N extends CommandName>(page: InProcessPage, name: N, args: CommandArgs<N>): Promise<CommandValue<N>> {
  const outcome = await page.client.command(name, args);
  if (!outcome.ok) throw new Error(`${name}: ${outcome.error.code} ${outcome.error.message}`);
  return outcome.value;
}
