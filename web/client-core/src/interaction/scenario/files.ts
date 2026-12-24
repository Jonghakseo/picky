/** Reads `contracts/voice/` for the tests. */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Scenario } from "./player";
import { playCursor, playInteraction } from "./player";
import type { ScenarioRecord } from "./record";
import { cursorRecord, interactionRecord } from "./record";

const FOLDER = fileURLToPath(new URL("../../../../../contracts/voice/", import.meta.url));

function read(path: string): unknown {
  return JSON.parse(readFileSync(`${FOLDER}${path}`, "utf8"));
}

/** The first slice, one scenario to a file. Picky's Swift tests play these too. */
export function sharedScenarios(): Scenario[] {
  return readdirSync(FOLDER).filter((name) => name.endsWith(".json")).map((name) => read(name) as Scenario);
}

/** The app's reducer tests as scenarios, by test name. */
export function portScenarios(): Map<string, Scenario> {
  const files = readdirSync(`${FOLDER}port`).filter((name) => name !== "generated.json");
  const scenarios = files.flatMap((name) => {
    const { machine, record, scenarios: list } = read(`port/${name}`) as Pick<Scenario, "machine" | "record"> & { scenarios: Scenario[] };
    return list.map((scenario) => [`${name.replace(/\.json$/, "")}/${scenario.name}`, { ...scenario, machine, record }] as const);
  });
  return new Map(scenarios);
}

export interface GeneratedAnswers {
  readonly sequencesPerDigest: number;
  /** A digest per scenario of the tests, over the whole state and not only what users meet. */
  readonly tests: Readonly<Record<string, string>>;
  readonly sets: Readonly<Record<string, { readonly sequences: number; readonly digests: readonly string[] }>>;
}

export function generatedAnswers(): GeneratedAnswers {
  return read("port/generated.json") as GeneratedAnswers;
}

export function recordsOf(scenario: Scenario): ScenarioRecord[] {
  if (scenario.machine === "cursor") return playCursor(scenario).map(cursorRecord);
  return playInteraction(scenario).map((transition) => interactionRecord(transition, scenario.record === "drawings"));
}

/** Effects compare as a set unless the step says that their order matters. */
export function comparable(record: ScenarioRecord, isOrdered: boolean): ScenarioRecord {
  const effects = (record.effects as ScenarioRecord[]).map((effect) => JSON.stringify(Object.entries(effect).sort()));
  return { ...record, effects: isOrdered ? effects : effects.sort() };
}
