// Writes contracts/voice/port/ from the Swift machines: the app's reducer tests as scenarios, and digests of generated sequences.
// usage: tsx record.mts <folder of the compiled harness> <folder to write> <file for the captured tests>
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { GENERATED_SETS, SEQUENCES_PER_DIGEST, batchDigests } from "../../web/client-core/src/interaction/scenario/generated-sets.ts";
import { startHarness } from "./harness.mts";

const [build, out, captureFile] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const swift = startHarness(`${build}/harness`);

// 1. The tests.
const run = spawnSync(`${build}/capture`, { env: { ...process.env, CAPTURE_FILE: captureFile }, encoding: "utf8" });
if (run.status !== 0) throw new Error(`the Swift tests failed\n${run.stdout}${run.stderr}`);
console.error(run.stdout.trim().split("\n").at(-1));
const UUID = /[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}/gi;

/** Random ids get numbers, so recording twice gives the same file; drawings' reveal timers get the names both players use. */
function normalized(scenario: any): any {
  const names = new Map<string, string>();
  let made = 0;
  for (const { event, reveals } of scenario.steps) {
    const count = event.agentAnnotationsRequested && event.agentAnnotationsRequested.mode !== "clear" ? event.agentAnnotationsRequested.annotations.length : 0;
    (reveals ?? []).forEach((id: string, index: number) => names.set(id.toLowerCase(), `reveal-${made + count - reveals.length + index + 1}`));
    made += count;
  }
  let numbered = 0;
  const text = JSON.stringify({ initial: scenario.initial, steps: scenario.steps.map(({ reveals: _, ...step }: any) => step) }, null, 0);
  // Numbered in the order the steps name them; the initial state is a dictionary without an order.
  const name = (id: string): string => {
    const key = id.toLowerCase();
    if (/^[0-9]0000000-0000-0000-0000-/.test(key)) return key;
    if (!names.has(key)) names.set(key, `90000000-0000-0000-0000-${String((numbered += 1)).padStart(12, "0")}`);
    return names.get(key)!;
  };
  for (const step of scenario.steps) JSON.stringify(sorted(step)).replace(UUID, name);
  return JSON.parse(text.replace(UUID, name));
}
/** Keys in a fixed order; flat dictionaries keyed by ids (Swift writes them in any order) by id. */
function sorted(value: any): any {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => [key, sorted(item)]));
}
const FLAT = ["pendingTextInputs", "pendingVoiceInputs", "visualNarrationSpeechMarkers"];
function sortedInitial(initial: any): any {
  const fields = sorted(initial);
  for (const key of FLAT) if (fields[key]) {
    const pairs = fields[key].flatMap((item: any, index: number, all: any[]) => (index % 2 === 0 ? [[item, all[index + 1]]] : []));
    fields[key] = pairs.sort(([a]: any, [b]: any) => (a < b ? -1 : 1)).flat();
  }
  if (fields.overlay?.visible) fields.overlay.visible.reason.sort();
  return fields;
}

const files = new Map<string, any[]>();
const digests: Record<string, string> = {};
for (const captured of JSON.parse(readFileSync(captureFile, "utf8"))) {
  const [suite, test] = captured.test.replace(/^capture\./, "").split("/");
  const { initial, steps } = normalized(captured);
  const file = `${suite}.${captured.machine}`;
  const scenarios = files.get(file) ?? [];
  files.set(file, scenarios);
  const base = test.replace(/\(.*/, "");
  const same = scenarios.filter(({ name }) => name.replace(/-\d+$/, "") === base).length;
  const scenario: any = { name: same === 0 ? base : `${base}-${same + 1}` };
  if (Object.keys(initial).length > 0) scenario.initial = sortedInitial(initial);
  const input = { machine: captured.machine, record: captured.machine === "interaction" ? "drawings" : undefined, initial: scenario.initial, steps };
  const { records, digest } = await swift.ask(input);
  scenario.steps = steps.map(({ at, id, correlation, event }: any, index: number) => ({ at, id: id?.toLowerCase(), correlation: correlation && sorted(correlation), event: sorted(event), expect: sorted(records[index]) }));
  scenarios.push(scenario);
  digests[`${file}/${scenario.name}`] = digest;
}
/** One step to a line, so a change shows the step it changed. */
function fileText(suite: string, machine: string, scenarios: any[]): string {
  const head = JSON.stringify({ source: `PickyTests/${suite}.swift`, machine, ...(machine === "interaction" && { record: "drawings" }) }).slice(0, -1);
  const one = ({ name, initial, steps }: any): string =>
    `    {"name": ${JSON.stringify(name)},${initial ? `\n     "initial": ${JSON.stringify(initial)},` : ""}\n     "steps": [\n${steps.map((step: any) => `      ${JSON.stringify(step)}`).join(",\n")}]}`;
  return `${head},\n  "scenarios": [\n${scenarios.map(one).join(",\n")}]}\n`;
}
for (const [file, scenarios] of files) {
  const [suite, machine] = file.split(".");
  writeFileSync(`${out}/${file}.json`, fileText(suite, machine, scenarios));
}

// 2. The generated sequences.
const sets: Record<string, unknown> = {};
for (const [name, { count, make }] of Object.entries(GENERATED_SETS)) {
  const answers: string[] = [];
  for (let seed = 1; seed <= count; seed += 1) answers.push((await swift.ask({ ...make(seed).input, digestOnly: true })).digest);
  sets[name] = { sequences: count, digests: batchDigests(answers) };
  console.error(`${name}: ${count} sequences`);
}
swift.end();
writeFileSync(`${out}/generated.json`, `${JSON.stringify({ sequencesPerDigest: SEQUENCES_PER_DIGEST, tests: digests, sets }, null, 1)}\n`);
