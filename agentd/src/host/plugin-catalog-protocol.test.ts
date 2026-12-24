import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema, EventEnvelopeSchema } from "../protocol.js";
import { PLUGIN_CATALOG_COMMAND_TYPES, PluginCatalogCommandSchema, PluginCatalogResultEventSchema, PluginCatalogResultSchema, PluginCatalogSnapshotEventSchema, PluginFilesChangedEventSchema } from "./plugin-catalog-protocol.js";

const contracts = path.join(process.cwd(), "..", "contracts", "plugin-catalog-protocol");
const fixtures = (suffix: string): { name: string; json: { type: string; result?: { kind: string } } }[] =>
  readdirSync(contracts).filter((name) => name.endsWith(suffix)).map((name) => ({ name, json: JSON.parse(readFileSync(path.join(contracts, name), "utf8")) as { type: string } }));
const EVENTS = { pluginCatalogSnapshot: PluginCatalogSnapshotEventSchema, pluginCatalogResult: PluginCatalogResultEventSchema, pluginFilesChanged: PluginFilesChangedEventSchema };

describe("plugin catalog protocol contract fixtures", () => {
  it("cover every command, event, and kind of result, and parse without dropping a field", () => {
    const [commands, events] = [fixtures(".command.json"), fixtures(".event.json")];
    for (const { name, json } of commands) expect(PluginCatalogCommandSchema.parse(json), name).toEqual(json);
    for (const { name, json } of events) expect(EVENTS[json.type as keyof typeof EVENTS].parse(json), name).toEqual(json);
    expect(new Set(commands.map(({ json }) => json.type))).toEqual(PLUGIN_CATALOG_COMMAND_TYPES);
    expect(new Set(events.map(({ json }) => json.type))).toEqual(new Set(Object.keys(EVENTS)));
    expect(new Set(events.flatMap(({ json }) => (json.result ? [json.result.kind] : [])))).toEqual(new Set(PluginCatalogResultSchema.options.map((option) => option.shape.kind.value)));
  });

  it("belong to the Host alone: no daemon message has their names", () => {
    for (const { name, json } of fixtures(".command.json")) expect(CommandEnvelopeSchema.safeParse(json).success, name).toBe(false);
    for (const { name, json } of fixtures(".event.json")) expect(EventEnvelopeSchema.safeParse(json).success, name).toBe(false);
  });
});
