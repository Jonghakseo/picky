import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isAbsoluteFilePath } from "../../platform/absolute-path.js";
import { CronJobsReader, createMissingFolder, type CronInstructions, type CronJobRecord } from "./cron-jobs-reader.js";

/** What the Mac app's readers answer for the same folders (`scripts/cron-jobs-fixture/run.sh`). */
type Content = string | { hex: string } | { repeat: string; count: number };
interface Case {
  name: string;
  start: string;
  end: string;
  maxLogReads?: number;
  jobs?: string;
  files: Record<string, Content>;
  folders: string[];
  links: Record<string, string>;
  instructions: { id: string; runAt?: string }[];
  createFolders: string[];
}

const contracts = path.join(import.meta.dirname, "../../../../contracts/cron-jobs");
const read = async <T>(name: string): Promise<T> => JSON.parse(await readFile(path.join(contracts, name), "utf8")) as T;
const cases = await read<Case[]>("cases.json");
const answers = await read<Record<string, unknown>[]>("answers.json");

let scratch: string;
let canLink = true;

beforeAll(async () => {
  scratch = await realpath(await mkdtemp(path.join(tmpdir(), "picky-cron-answers-")));
  // Windows lets only an administrator, or a PC in developer mode, make links.
  canLink = await symlink(scratch, path.join(scratch, "link")).then(() => true, () => false);
});
afterAll(async () => { await rm(scratch, { recursive: true, force: true }); });

const bytes = (content: Content): Buffer => (typeof content === "string" ? Buffer.from(content) : "hex" in content ? Buffer.from(content.hex, "hex") : Buffer.from(content.repeat.repeat(content.count)));

describe("Cron's files, read as the Mac app reads them", () => {
  it("has the cases it was recorded with", () => expect(answers).toHaveLength(cases.length));

  // parity: P19-158, P19-159, P19-160, P19-161, P19-162, P19-163, P19-164, P19-165, P19-166, P19-167, P19-168, P19-169, P19-170
  it.each(cases.map((entry, index) => [entry.name, entry, index] as const))("%s", async (_name, entry, index) => {
    if (Object.keys(entry.links).length > 0 && !canLink) return;
    const root = path.join(scratch, String(index));
    const cron = path.join(root, "agent", "cron");
    const fill = (text: string): string => (/^\{(?:cron|root)\}/.test(text) ? path.join(text.startsWith("{cron}") ? cron : root, ...text.slice(6).split("/")) : text);
    // A path with `..` must arrive as it was written.
    const inText = (text: string): string => text.replaceAll("{cron}", JSON.stringify(cron).slice(1, -1)).replaceAll("{root}", JSON.stringify(root).slice(1, -1));
    const plain = (text: string): string => text.replaceAll(cron, "{cron}").replaceAll(root, "{root}").replaceAll(isAbsoluteFilePath(text) ? path.sep : "/", "/");
    const put = async (file: string, write: (target: string) => Promise<unknown>): Promise<void> => { await mkdir(path.dirname(fill(file)), { recursive: true }); await write(fill(file)); };
    await mkdir(cron, { recursive: true });
    for (const folder of entry.folders) await mkdir(fill(folder), { recursive: true });
    for (const [file, content] of Object.entries(entry.files)) await put(file, (target) => writeFile(target, bytes(content)));
    for (const [link, target] of Object.entries(entry.links)) await put(link, (at) => symlink(fill(target), at));
    if (entry.jobs !== undefined) await writeFile(path.join(cron, "jobs.json"), inText(entry.jobs));

    const reader = new CronJobsReader(cron);
    const reading = await reader.read();
    const jobs = reading.state === "jobs" ? reading.jobs : [];
    const runs = await reader.readRuns(jobs, Date.parse(entry.start), Date.parse(entry.end), entry.maxLogReads);
    const instructions = await Promise.all(entry.instructions.map(async ({ id, runAt }) => {
      const job = jobs.find((candidate) => candidate.id === id);
      return job ? summary(await reader.readInstructions(job, runAt === undefined ? undefined : Date.parse(runAt))) : null;
    }));
    const createFolders: string[] = [];
    for (const id of entry.createFolders) {
      const job = jobs.find((candidate) => candidate.id === id);
      createFolders.push(job ? (await createMissingFolder(job))?.failure ?? "created" : "noJob");
    }
    expect({
      state: reading.state, ...(reading.state === "unsupportedVersion" ? { version: reading.version } : {}),
      ...(reading.state === "jobs" ? { jobs: jobs.map((job) => shown(job, runs.get(job.id)!, plain)) } : {}), instructions, createFolders,
    }).toEqual(answers[index]);
  });
});

function shown(job: CronJobRecord, runs: { executions: { at: string; exitCode: number | null }[]; truncated: boolean }, plain: (text: string) => string): unknown {
  const { lastRunLog: _log, lastRunPromptFile: _prompt, blocker, promptFile, ...rest } = job;
  const time = (value: string | undefined): number | undefined => (value === undefined ? undefined : Date.parse(value));
  return {
    ...rest, ...(promptFile === undefined ? {} : { promptFile: plain(promptFile) }),
    ...(blocker ? { blocker: without({ ...blocker, cwd: blocker.cwd === undefined ? undefined : plain(blocker.cwd), since: time(blocker.since), lastCheck: time(blocker.lastCheck) }) } : {}),
    executions: runs.executions.map((run) => ({ at: Date.parse(run.at), exitCode: run.exitCode })), historyTruncated: runs.truncated,
  };
}

const without = (fields: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

function summary({ instructions, isHistorical }: { instructions: CronInstructions; isHistorical: boolean }): unknown {
  if (instructions.state !== "loaded") return { state: instructions.state, isHistorical };
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(instructions.text)];
  return { state: "loaded", length: instructions.text.length, start: graphemes.slice(0, 40).map(({ segment }) => segment).join(""), isHistorical };
}
