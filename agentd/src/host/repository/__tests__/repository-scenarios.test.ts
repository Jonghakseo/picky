import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { mapConcurrently } from "../plain-files.js";
import { ProcessRunner } from "../process-runner.js";
import { queryRepository } from "../repository-service.js";
import {
  clearGitLocalEnvironment,
  comparable,
  readScenario,
  ScenarioWorkspace,
  type ScenarioFile,
  type ScenarioStep,
} from "./scenario-workspace.js";

// A run inside a git hook or a linked worktree must not reach this repository.
clearGitLocalEnvironment();

// contracts/repository/scenarios/ records what today's Swift code answers for seeded repositories
// (contracts/repository/README.md). The service must give the same answers.
//
// A scenario builds its repository step by step and asks its questions in between, so one
// scenario's steps run in order. Scenarios do not depend on each other and run a few at a time
// (all of them in sequence take about 40 s); each question is still its own test, named by
// scenario and step.
const SCENARIOS_AT_ONCE = 4;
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

/**
 * Recorded values that come from the Mac's filesystem or Foundation, not from the code under test.
 * Each is skipped with its reason and reported; the recorded value is left as it is.
 */
const PLATFORM_ARTIFACTS: Readonly<Record<string, string>> = {
  "not-a-repository#21":
    "recorded on macOS, where Foundation's FileManager enumerator returns file names decomposed (NFD: `U` + U+0308, which sorts before `a`); " +
    "the service lists names as the filesystem holds them. The walk itself is covered in repository-service.test.ts.",
};

type Outcome = { actual: unknown } | { failure: unknown };

async function runScenario(name: string): Promise<Outcome[]> {
  const scenario = scenarios.get(name) as ScenarioFile;
  const runner = new ProcessRunner();
  const workspace = new ScenarioWorkspace(scenario);
  const outcomes: Outcome[] = [];
  try {
    workspace.prepare();
    let failure: unknown;
    for (const [index, step] of scenario.steps.entries()) {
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
        const answer = await queryRepository({ runner }, workspace.cwdFor(step), workspace.queryFor(step));
        outcomes[index] = { actual: workspace.recordable(answer, step.digest === true) };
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
}, 180_000);

describe("scenario directory", () => {
  it("has scenarios", () => {
    expect(existsSync(scenarioDirectory)).toBe(true);
    expect(scenarioNames.length).toBeGreaterThan(0);
  });
});

describe.each(scenarioNames)("repository scenario %s", (name) => {
  (scenarios.get(name) as ScenarioFile).steps.forEach((step, index) => {
    if (step.query === undefined) return;
    const label = `step ${index}: ${String(step.query.kind)}${step.cwd ? ` in ${step.cwd}` : ""}${step.note || step.knownIssue ? " (recorded as is)" : ""}`;
    const artifact = PLATFORM_ARTIFACTS[`${name}#${index}`];
    const skipReason = artifact ?? (runningAsRoot && needsReadDenial(name, step) ? "running as root: chmod 000 does not deny reads" : undefined);
    it.skipIf(skipReason !== undefined)(skipReason === undefined ? label : `${label} [skipped: ${skipReason}]`, () => {
      const outcome = (results.get(name) as Outcome[])[index] as Outcome;
      if ("failure" in outcome) throw outcome.failure;
      expect(comparable(outcome.actual)).toBe(comparable(step.expect));
    });
  });
});
