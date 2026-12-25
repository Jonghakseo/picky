import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema, EventEnvelopeSchema } from "../../protocol.js";
import { CRON_JOBS_COMMAND_TYPES, CronJobsCommandSchema, CronJobsResultEventSchema, CronJobsResultSchema, CronJobsSnapshotEventSchema } from "./cron-jobs-protocol.js";

const contracts = path.join(import.meta.dirname, "../../../../contracts/cron-jobs-protocol");
const fixtures = (suffix: string): { name: string; json: { type: string; result?: { kind: string } } }[] =>
  readdirSync(contracts).filter((name) => name.endsWith(suffix)).map((name) => ({ name, json: JSON.parse(readFileSync(path.join(contracts, name), "utf8")) as { type: string } }));
const EVENTS = { cronJobsSnapshot: CronJobsSnapshotEventSchema, cronJobsResult: CronJobsResultEventSchema };

describe("scheduled jobs protocol contract fixtures", () => {
  it("cover every command, event, and kind of result, and parse without dropping a field", () => {
    const [commands, events] = [fixtures(".command.json"), fixtures(".event.json")];
    for (const { name, json } of commands) expect(CronJobsCommandSchema.parse(json), name).toEqual(json);
    for (const { name, json } of events) expect(EVENTS[json.type as keyof typeof EVENTS].parse(json), name).toEqual(json);
    expect(new Set(commands.map(({ json }) => json.type))).toEqual(CRON_JOBS_COMMAND_TYPES);
    expect(new Set(events.map(({ json }) => json.type))).toEqual(new Set(Object.keys(EVENTS)));
    expect(new Set(events.flatMap(({ json }) => (json.result ? [json.result.kind] : [])))).toEqual(new Set(CronJobsResultSchema.options.map((option) => option.shape.kind.value)));
  });

  it("belong to the Host alone: no daemon message has their names", () => {
    for (const { name, json } of fixtures(".command.json")) expect(CommandEnvelopeSchema.safeParse(json).success, name).toBe(false);
    for (const { name, json } of fixtures(".event.json")) expect(EventEnvelopeSchema.safeParse(json).success, name).toBe(false);
  });
});
