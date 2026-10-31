import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CommandEnvelopeSchema, EventEnvelopeSchema } from "../../protocol.js";

// `getConnectorAccess` and `connectorAccess` carry a short-lived Google token between daemons; the app never sends or
// decodes them, so Swift's fixture decoding (`contracts/protocol`) must not see them. They live here instead.
const accessFixtures = join(process.cwd(), "..", "contracts", "connectors");

describe("connector access fixtures", () => {
  for (const name of readdirSync(accessFixtures).filter((file) => file.endsWith(".request.json"))) {
    it(`parses command fixture ${name}`, () => {
      expect(() => CommandEnvelopeSchema.parse(JSON.parse(readFileSync(join(accessFixtures, name), "utf8")))).not.toThrow();
    });
  }

  for (const name of readdirSync(accessFixtures).filter((file) => file.endsWith(".event.json"))) {
    it(`parses event fixture ${name}`, () => {
      expect(() => EventEnvelopeSchema.parse(JSON.parse(readFileSync(join(accessFixtures, name), "utf8")))).not.toThrow();
    });
  }
});
