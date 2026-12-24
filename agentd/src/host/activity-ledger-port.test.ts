/** The ledger's rules against what the Mac app's Swift code answered (`scripts/host-rules-fixture/run.sh` records the answers). */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { earnedMedals, weekendDays, type EarnedMedals, type MedalStatistics } from "./activity-ledger-medals.js";
import { activityOfCommand, activityOfEvent, EMPTY_ACTIVITY_LEDGER, recordActivity, type ActivityDays, type ActivityEntry, type ActivityKind } from "./activity-ledger-policy.js";

interface Step { do: string; now: number; kind?: ActivityKind; count?: number; id?: string; at?: number; source?: string; screenshots?: number; display?: string; contextId?: string; mode?: string; marks?: number }
interface PickleInput { project: string; createdAt: number; lastActivityAt: number; status?: string; followUpCount?: number; delegationCount?: number; changedFileCount?: number; artifactCount?: number; toolCallCount?: number; subagentCount?: number }
type Case =
  | { rule: "ledger"; input: { timeZone: string; steps: Step[] }; answer: unknown }
  | { rule: "medals"; input: { timeZone: string; locale?: string; now: number; records: PickleInput[]; usage: Array<[string, number, number, number]>; activity: ActivityDays; recorded: EarnedMedals }; answer: EarnedMedals };

const cases = JSON.parse(readFileSync(new URL("../../../contracts/host-rules/activity-ledger.json", import.meta.url), "utf8")) as Case[];
const casesOf = <Rule extends Case["rule"]>(rule: Rule): Array<Extract<Case, { rule: Rule }>> => cases.filter((each): each is Extract<Case, { rule: Rule }> => each.rule === rule);

const originalZone = process.env.TZ;
afterEach(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

/** The frames as they pass through the Host. */
function entriesOf(step: Step): ActivityEntry[] {
  const context = step.source === undefined ? undefined : { source: step.source, screenshots: Array.from({ length: step.screenshots ?? 0 }, () => ({})), ...(step.display === undefined ? {} : { displayTranscript: step.display }) };
  const request = { id: step.id, ...(step.contextId === undefined ? {} : { contextId: step.contextId }) };
  switch (step.do) {
    case "record": return [{ kind: step.kind!, count: step.count, id: step.id, at: step.at }];
    case "main": return activityOfCommand({ type: "routeTask", context });
    case "pointer": return activityOfEvent({ type: "pointerOverlayRequested", request });
    case "annotation": return activityOfEvent({ type: "annotationOverlayRequested", request: { ...request, mode: step.mode, annotations: Array.from({ length: step.marks ?? 0 }, () => ({})) } });
    default: return activityOfCommand({ type: step.do, sessionId: "s", ...(context ? { context } : {}) });
  }
}

describe("the activity ledger's rules, as the Mac app answers", () => {
  // parity: P12-002, P12-003, P12-004, P12-005
  it("counts the same things on the same days, and an id once", () => {
    expect(casesOf("ledger").length).toBeGreaterThan(80);
    for (const { input, answer } of casesOf("ledger")) {
      process.env.TZ = input.timeZone;
      const { days, seen } = input.steps.reduce((ledger, step) => recordActivity(ledger, entriesOf(step), step.now), EMPTY_ACTIVITY_LEDGER);
      expect({ days, seen }, JSON.stringify(input).slice(0, 2_000)).toEqual(answer);
    }
  });

  // parity: P12-049, P12-050, P12-053, P12-054
  it("dates every medal the same, over days, regions, and the days the clocks change", () => {
    expect(casesOf("medals").length).toBeGreaterThan(50);
    const proven = new Set<string>();
    for (const { input, answer } of casesOf("medals")) {
      process.env.TZ = input.timeZone;
      const statistics: MedalStatistics = {
        records: input.records.map((record, index) => ({
          id: `pickle-${index}`, title: "", category: "unclassified", reviewCount: 0, activeDurationMs: 0, totalTokens: 0, followUpCount: 0, delegationCount: 0, changedFileCount: 0, artifactCount: 0, toolCallCount: 0, subagentCount: 0,
          ...record, createdAt: new Date(record.createdAt).toISOString(), lastActivityAt: new Date(record.lastActivityAt).toISOString(),
        })),
        usageSamples: input.usage.map(([day, inputTokens, outputTokens, cacheTokens]) => ({ day, provider: "p", model: "m", inputTokens, outputTokens, cacheTokens })),
      };
      const earned = earnedMedals(statistics, input.activity, input.recorded, input.now, weekendDays((input.locale ?? "en_US").replace("_", "-")));
      expect(earned, `${input.timeZone} ${input.locale} ${new Date(input.now).toISOString()}`).toEqual(answer);
      for (const medal of Object.keys(answer)) if (!(medal in input.recorded)) proven.add(medal.split(".")[0]!);
    }
    // Every badge is earned somewhere in the cases, so none of the 31 is compared as "never".
    expect(proven.size).toBe(31);
  });
});
