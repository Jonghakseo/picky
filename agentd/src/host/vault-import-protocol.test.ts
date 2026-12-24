import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandEnvelopeSchema } from "../protocol.js";
import { VAULT_IMPORT_COMMAND_TYPES, VaultImportCommandSchema, VaultImportUpdatedEventSchema } from "./vault-import-protocol.js";

const folder = new URL("../../../contracts/vault/import/", import.meta.url);
const fixtures = (suffix: string) => readdirSync(folder).filter((name) => name.endsWith(suffix)).map((name) => ({ name, json: JSON.parse(readFileSync(new URL(name, folder), "utf8")) as { type: string } }));

it("vault import fixtures parse without dropping a field, cover every command, and stay out of the daemon command set", () => {
  for (const { name, json } of fixtures(".command.json")) {
    expect(VaultImportCommandSchema.parse(json), name).toEqual(json);
    expect(CommandEnvelopeSchema.safeParse(json).success, name).toBe(false);
  }
  expect(new Set(fixtures(".command.json").map(({ json }) => json.type))).toEqual(VAULT_IMPORT_COMMAND_TYPES);
  expect(fixtures(".event.json").length).toBeGreaterThan(0);
  for (const { name, json } of fixtures(".event.json")) expect(VaultImportUpdatedEventSchema.parse(json), name).toEqual(json);
});
