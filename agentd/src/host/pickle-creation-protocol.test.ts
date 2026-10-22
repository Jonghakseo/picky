/**
 * The messages between the primary and the Host's client link (`pickleCreation`, step 2f), pinned by the fixtures in
 * `contracts/pickle-creation/`. The app has no part in them: the Host holds the capability, so there is no Swift side.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DESKTOP_BRIDGE_CAPABILITIES, resolveClientProfile } from "../domain/client-profile.js";
import { CommandEnvelopeSchema, EventEnvelopeSchema } from "../protocol.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "contracts", "pickle-creation");
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(root, name), "utf8"));

describe("the pickleCreation messages", () => {
  it("parses every fixture as the command or event its name says", () => {
    const names = readdirSync(root).filter((name) => name.endsWith(".json"));
    expect(names.sort()).toEqual([
      "complete-pickle-creation-failed.command.json",
      "complete-pickle-creation.command.json",
      "pickle-creation-requested-empty.event.json",
      "pickle-creation-requested.event.json",
      "register-pickle-creation-holder.command.json",
    ]);
    for (const name of names) {
      const schema = name.endsWith(".event.json") ? EventEnvelopeSchema : CommandEnvelopeSchema;
      expect(() => schema.parse(fixture(name)), name).not.toThrow();
    }
  });

  it("never makes its holder a desktop client: only the Host holds it, and it is not a bridge capability", () => {
    expect(DESKTOP_BRIDGE_CAPABILITIES).not.toContain("pickleCreation");
    expect(resolveClientProfile({ capabilities: ["pickleCreation"] })).toBe("core");
  });

  it("carries a failure as a message and no session, and a success as the created session's id", () => {
    expect(CommandEnvelopeSchema.parse(fixture("complete-pickle-creation-failed.command.json"))).toMatchObject({ errorMessage: expect.any(String) });
    expect(CommandEnvelopeSchema.parse(fixture("complete-pickle-creation.command.json"))).toMatchObject({ createdSessionId: "session-new-001", session: { id: "session-new-001" } });
  });
});
