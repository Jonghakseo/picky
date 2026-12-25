/** The scheduled jobs as a client meets them: through the Host's session endpoint, with real files. */
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeClient, FakeNetwork, FakeTopology, registrationCommand, type FakeDaemon } from "./__tests__/session-testkit.js";
import { CronJobsResultEventSchema, CronJobsSnapshotEventSchema } from "./cron-jobs/cron-jobs-protocol.js";
import { CronJobsReader } from "./cron-jobs/cron-jobs-reader.js";
import { CronJobsService } from "./cron-jobs/cron-jobs-service.js";
import { PiSessionOwners } from "./cron-jobs/pi-session-owners.js";
import { SessionDirectory } from "./session-directory.js";
import { SessionEndpoint } from "./session-endpoint.js";

let root: string;
let cronDir: string;
let network: FakeNetwork;
let primary: FakeDaemon;
let endpoint: SessionEndpoint;
let service: CronJobsService;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "picky-cron-jobs-"));
  cronDir = path.join(root, "agent", "cron");
  await mkdir(path.join(cronDir, "prompts"), { recursive: true });
  service = new CronJobsService({ reader: new CronJobsReader(cronDir), owners: new PiSessionOwners(path.join(root, "support")), scheduler: "host", pollMs: 20 });
  network = new FakeNetwork();
  primary = network.addDaemon(1000);
  const topology = new FakeTopology();
  topology.setPrimary(1000);
  endpoint = new SessionEndpoint({ topology, connector: network.connector, directory: new SessionDirectory("host-test"), cronJobs: service, timing: { backoff: { initialMs: 1, maxMs: 4 } } });
});
afterEach(async () => {
  service.stop();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const write = (...jobs: object[]): Promise<void> => writeFile(path.join(cronDir, "jobs.json"), JSON.stringify({ version: 2, jobs, history: [] }));
const daily = { id: "daily", name: "Daily", enabled: true, schedule: "0 9 * * *", nextRunAt: "2026-09-19T09:00:00.000Z" };

let nextId = 0;
async function connect(capabilities: string[] = ["cronJobs"]) {
  const client = new FakeClient();
  const connection = endpoint.connect(client);
  const send = (frame: object): void => connection.receive(JSON.stringify(frame));
  send({ ...registrationCommand("R"), capabilities: ["sessionProjectionV2", ...capabilities] });
  await network.quiesce();
  const snapshots = () => client.framesOfType("cronJobsSnapshot").map((frame) => CronJobsSnapshotEventSchema.parse(frame));
  if (capabilities.includes("cronJobs")) await vi.waitFor(() => expect(snapshots().length).toBeGreaterThan(0));
  return {
    client, snapshots,
    async ask(type: string, fields: object = {}): Promise<Record<string, unknown>> {
      const id = `cmd-${(nextId += 1)}`;
      send({ id, protocolVersion: "2026-08-25", type, ...fields });
      return vi.waitFor(() => {
        const answer = client.frames.find((frame) => frame.commandId === id && ["ack", "error", "cronJobsResult"].includes(frame.type as string));
        if (!answer) throw new Error(`${type} was not answered`);
        return answer;
      }, 5_000);
    },
  };
}

describe("a client of the scheduled jobs", () => {
  it("is given the jobs when it registers and again after every change, and no daemon hears of it", async () => {
    const page = await connect();
    expect(page.snapshots()).toMatchObject([{ state: "missing", scheduler: "host", cronDir, jobs: [] }]);
    await write(daily);
    await vi.waitFor(() => expect(page.snapshots()).toHaveLength(2));
    expect(page.snapshots()[1]).toMatchObject({ state: "jobs", jobs: [{ id: "daily", displayName: "Daily", status: "active", nextRunAt: "2026-09-19T09:00:00.000Z" }] });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(page.snapshots()).toHaveLength(2);
    expect(primary.current.frames).toMatchObject([{ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"] }]);
  });

  // parity: P22-215
  it("keeps the last jobs while the file is half written", async () => {
    await write(daily);
    const page = await connect();
    await writeFile(path.join(cronDir, "jobs.json"), '{"version":2,"jobs":[');
    await page.ask("refreshCronJobs");
    expect(page.snapshots().at(-1)).toMatchObject({ state: "malformed", commandId: expect.any(String), jobs: [{ id: "daily" }] });
  });

  it("is refused without the registration", async () => {
    const other = await connect([]);
    expect(await other.ask("refreshCronJobs")).toMatchObject({ type: "error", code: "cronJobsNotRegistered" });
    expect(other.snapshots()).toEqual([]);
  });

  // parity: P19-171, P22-216
  it("names the Pickle that keeps a session's job", async () => {
    const sessionFile = path.join(root, "sessions", "2026-09-01T00-00-00-000Z_pi-1.jsonl");
    await mkdir(path.join(root, "support", "sessions", "session-1"), { recursive: true });
    await writeFile(path.join(root, "support", "sessions", "session-1", "session-1.json"), JSON.stringify({ id: "session-1", piSessionFilePath: sessionFile }));
    await write({ ...daily, scope: "session", sessionId: "pi-1", sessionFile }, { ...daily, id: "other", scope: "session", sessionId: "pi-2" });
    const page = await connect();
    expect(page.snapshots()[0]!.jobs.map((job) => job.session)).toEqual([{ id: "pi-1", file: sessionFile, pickleSessionId: "session-1" }, { id: "pi-2" }]);
  });

  it("reads the runs of a month and the instructions of a job", async () => {
    await write({ ...daily, promptFile: path.join(cronDir, "prompts", "daily.md") }, { ...daily, id: "quiet", name: "Quiet" });
    await writeFile(path.join(cronDir, "prompts", "daily.md"), "# Daily\n");
    await mkdir(path.join(cronDir, "runs", "daily"), { recursive: true });
    await writeFile(path.join(cronDir, "runs", "daily", "2026-09-18T09-00-00-000Z.log"), "# cron run: daily\nexitCode: 1\n");
    const page = await connect();
    const runs = CronJobsResultEventSchema.parse(await page.ask("readCronRuns", { start: "2026-09-01T00:00:00.000Z", end: "2026-10-01T00:00:00.000Z" }));
    expect(runs.result).toEqual({ kind: "runs", jobs: [{ id: "daily", executions: [{ at: "2026-09-18T09:00:00.000Z", exitCode: 1 }], historyTruncated: false }] });
    const instructions = CronJobsResultEventSchema.parse(await page.ask("readCronJobInstructions", { cronJobId: "daily" }));
    expect(instructions.result).toEqual({ kind: "instructions", state: "loaded", text: "# Daily\n", isHistorical: false });
    // client-core takes a result only once its ack is here.
    expect(page.client.frames.filter((frame) => frame.type === "ack").map((frame) => frame.commandId)).toEqual([runs.commandId, instructions.commandId]);
    expect(await page.ask("readCronJobInstructions", { cronJobId: "gone" })).toMatchObject({ type: "error", code: "cronJobNotFound" });
  });

  it("answers also when the files could not be read", async () => {
    const page = await connect();
    vi.spyOn(CronJobsReader.prototype, "readRuns").mockRejectedValueOnce(new Error("EIO"));
    expect(await page.ask("readCronRuns", { start: "2026-09-01T00:00:00.000Z", end: "2026-10-01T00:00:00.000Z" })).toMatchObject({ type: "error", code: "cronJobsFailed" });
  });

  // parity: P11-190
  it("makes the folder a job lost, and every client sees that the job can run", async () => {
    const cwd = path.join(root, "work", "gone");
    await write({ ...daily, cwd }, { ...daily, id: "fine", cwd: root });
    const [page, other] = [await connect(), await connect()];
    expect(page.snapshots()[0]!.jobs.find((job) => job.id === "daily")!.blocker).toMatchObject({ reason: "missingFolder", cwd });
    expect(await page.ask("createCronJobFolder", { cronJobId: "fine" })).toMatchObject({ type: "error", code: "cronJobFolderNotMissing" });
    expect(await page.ask("createCronJobFolder", { cronJobId: "daily" })).toMatchObject({ type: "ack" });
    expect((await stat(cwd)).isDirectory()).toBe(true);
    expect(other.snapshots().at(-1)!.jobs.some((job) => job.blocker)).toBe(false);
  });
});
