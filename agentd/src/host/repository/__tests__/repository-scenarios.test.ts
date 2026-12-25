import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { mapConcurrently } from "../plain-files.js";
import { ProcessRunner } from "../process-runner.js";
import { queryRepository } from "../repository-service.js";
import type { RepositoryProcessRunner, RepositoryQuery, RepositoryServiceDeps } from "../repository-types.js";
import {
  appliesHere,
  canCreateSymlinks,
  clearGitLocalEnvironment,
  comparable,
  notExpressibleHere,
  readScenario,
  ScenarioWorkspace,
  type ScenarioFile,
  type ScenarioQuestion,
  type ScenarioStep,
} from "./scenario-workspace.js";

// A run inside a git hook or a linked worktree must not reach this repository.
clearGitLocalEnvironment();

// contracts/repository/scenarios/ records what the Swift code answered for seeded repositories, until step 3a-3c deleted that
// code (contracts/repository/README.md). The recorded answers are the spec now; the service must give the same answers.
//
// A scenario builds its repository step by step and asks its questions in between, so one
// scenario's steps run in order. Scenarios do not depend on each other and run a few at a time
// (all of them in sequence take about 40 s); each question is still its own test, named by
// scenario and step.
// Starting git takes about ten times as long on Windows.
const SCENARIOS_AT_ONCE = process.platform === "win32" ? 2 : 4;
const scenarioDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../contracts/repository/scenarios");
const scenarioNames = readdirSync(scenarioDirectory)
  .filter((file) => file.endsWith(".json"))
  .map((file) => file.slice(0, -".json".length))
  .sort();
const scenarios = new Map<string, ScenarioFile>(scenarioNames.map((name) => [name, readScenario(path.join(scenarioDirectory, `${name}.json`))]));

const runningAsRoot = process.getuid?.() === 0;

/** The expectations of the unreadable-file scenario hold only when `chmod 000` denies reads, which root's does not. */
function needsReadDenial(name: string, step: ScenarioStep): boolean {
  if (name !== "unreadable-untracked-file") return false;
  return step.query?.kind !== "file" || step.query.path === "secret.txt";
}

const here = { platform: process.platform, symlinks: canCreateSymlinks() };

/** Why the repository a question is about cannot exist on this machine: the first build step before it that cannot be made here. */
function notBuildable(scenario: ScenarioFile, index: number): string | undefined {
  for (const step of scenario.steps.slice(0, index)) {
    const reason = appliesHere(step) ? notExpressibleHere(step, here) : undefined;
    if (reason !== undefined) return `not expressible here: ${reason}`;
  }
  return undefined;
}

/** The recorded answers say nothing about speed, so a busy machine must not turn one into a timeout: git gets six times the service's budget. */
function patient(runner: ProcessRunner): RepositoryProcessRunner {
  return { run: (request) => runner.run({ ...request, timeoutMs: request.timeoutMs * 6 }) };
}

type Outcome = { actual: unknown; error?: string } | { failure: unknown };

/**
 * Asks as the Mac's review window does: probe the folder first, then ask with the probe's `root` and what it answered, as the
 * deleted Swift oracle did, calling its probe and then each method with that repository. A folder the probe finds missing is asked about
 * as it is, so the service's own check of the folder gives the recorded `folderMissing`.
 */
async function askLikeTheReviewWindow(deps: RepositoryServiceDeps, cwd: string, question: ScenarioQuestion) {
  if (question.kind === "summary" || question.kind === "probe") return queryRepository(deps, cwd, question);
  const probe = await queryRepository(deps, cwd, { kind: "probe" });
  if ("error" in probe) {
    if (probe.error.code !== "folderMissing") return probe;
    return queryRepository(deps, cwd, { ...question, repository: { isGitRepository: false } } as RepositoryQuery);
  }
  if (probe.kind !== "probe") throw new Error("a probe answered with another document");
  const facts = {
    isGitRepository: probe.isGitRepository,
    ...(probe.baseRef === undefined ? {} : { baseRef: probe.baseRef }),
    ...(probe.baseCommit === undefined ? {} : { baseCommit: probe.baseCommit }),
  };
  return queryRepository(deps, probe.root, { ...question, repository: facts } as RepositoryQuery);
}

async function runScenario(name: string): Promise<Outcome[]> {
  const scenario = scenarios.get(name) as ScenarioFile;
  const runner = new ProcessRunner();
  const workspace = new ScenarioWorkspace(scenario);
  const outcomes: Outcome[] = [];
  try {
    workspace.prepare();
    let failure: unknown;
    for (const [index, step] of scenario.steps.entries()) {
      if (!appliesHere(scenario) || !appliesHere(step)) continue;
      // Every later question is skipped too, with this reason.
      if (notExpressibleHere(step, here) !== undefined) break;
      if (step.query === undefined) {
        // A broken build step fails every later question of the scenario, not only the next one.
        if (failure === undefined) {
          try {
            workspace.perform(step, index);
          } catch (error) {
            failure = error;
          }
        }
        continue;
      }
      if (failure !== undefined) {
        outcomes[index] = { failure };
        continue;
      }
      try {
        const answer = await askLikeTheReviewWindow({ runner: patient(runner) }, workspace.cwdFor(step), workspace.queryFor(step));
        outcomes[index] = {
          actual: workspace.recordable(answer, step.digest === true),
          ...("error" in answer ? { error: answer.error.message ?? answer.error.code } : {}),
        };
      } catch (error) {
        outcomes[index] = { failure: error };
      }
    }
  } finally {
    await runner.killAll();
    workspace.cleanUp();
  }
  return outcomes;
}

const results = new Map<string, Outcome[]>();

beforeAll(async () => {
  await mapConcurrently(scenarioNames, SCENARIOS_AT_ONCE, async (name) => {
    results.set(name, await runScenario(name));
  });
}, 600_000);

describe("scenario directory", () => {
  it("has scenarios", () => {
    expect(existsSync(scenarioDirectory)).toBe(true);
    expect(scenarioNames.length).toBeGreaterThan(0);
  });
});

// parity: P06-007
describe.each(scenarioNames)("repository scenario %s", (name) => {
  (scenarios.get(name) as ScenarioFile).steps.forEach((step, index) => {
    if (step.query === undefined) return;
    const label = `step ${index}: ${String(step.query.kind)}${step.cwd ? ` in ${step.cwd}` : ""}${step.note || step.knownIssue ? " (recorded as is)" : ""}`;
    const scenario = scenarios.get(name) as ScenarioFile;
    const skipReason = !appliesHere(scenario) || !appliesHere(step)
      ? `recorded for ${(step.platforms ?? scenario.platforms ?? []).join(", ")} only`
      : runningAsRoot && needsReadDenial(name, step)
        ? "running as root: chmod 000 does not deny reads"
        : notBuildable(scenario, index);
    it.skipIf(skipReason !== undefined)(skipReason === undefined ? label : `${label} [skipped: ${skipReason}]`, () => {
      const outcome = (results.get(name) as Outcome[])[index] as Outcome;
      if ("failure" in outcome) throw outcome.failure;
      // The recorded answers hold no error text, so a failure names it.
      expect(comparable(outcome.actual), outcome.error).toBe(comparable(step.expect));
    });
  });
});
