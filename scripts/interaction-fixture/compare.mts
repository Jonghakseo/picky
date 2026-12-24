// Finds where the TypeScript port and the Swift machines part: run.sh --compare <set> <first seed> <count>.
import { digestOf } from "../../web/client-core/src/interaction/scenario/canonical.ts";
import { GENERATED_SETS } from "../../web/client-core/src/interaction/scenario/generated-sets.ts";
import { startHarness } from "./harness.mts";

const [executable, set, first, count] = [process.argv[2], process.argv[3], Number(process.argv[4]), Number(process.argv[5])];
const make = GENERATED_SETS[set]?.make;
if (!make || !Number.isInteger(first) || !Number.isInteger(count)) throw new Error(`usage: --compare <${Object.keys(GENERATED_SETS).join("|")}> <first seed> <count>`);
const swift = startHarness(executable);
let wrong = 0;
for (let seed = first; seed < first + count; seed += 1) {
  const { input, answers } = make(seed);
  if ((await swift.ask({ ...input, digestOnly: true })).digest === digestOf(answers)) continue;
  wrong += 1;
  if (wrong > 3) continue;
  const { full } = (await swift.ask({ ...input, digestOnly: true, full: true })) as { full: string[] };
  const step = answers.findIndex((answer, index) => answer !== full[index]);
  const [mine, theirs] = [answers[step], full[step] ?? ""];
  let at = 0;
  while (at < mine.length && mine[at] === theirs[at]) at += 1;
  const around = (text: string): string => text.slice(Math.max(0, at - 150), at + 150);
  const list = Object.values(input).find(Array.isArray) as unknown[] | undefined;
  console.log(`seed ${seed}, step ${step}: ${JSON.stringify(list?.[step])}\n  TypeScript …${around(mine)}\n  Swift      …${around(theirs)}`);
}
swift.end();
console.log(`${set}: ${count} compared, ${wrong} differ`);
process.exitCode = wrong > 0 ? 1 : 0;
