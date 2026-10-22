/**
 * The messages between a daemon and the Host's link to it (`pickleCompletion`, step 2g), and the notice the Host sends desktop
 * clients, pinned by the fixtures in `contracts/pickle-completion/`. The notice is the only one the app decodes; the Swift side
 * reads the same file (`ProtocolContractTests`).
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DESKTOP_BRIDGE_CAPABILITIES, DESKTOP_ONLY_EVENT_TYPES, resolveClientProfile } from "../domain/client-profile.js";
import { CommandEnvelopeSchema, EventEnvelopeSchema } from "../protocol.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "contracts", "pickle-completion");
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(root, name), "utf8"));

describe("the pickleCompletion messages", () => {
  it("parses every fixture as the command or event its name says", () => {
    const names = readdirSync(root).filter((name) => name.endsWith(".json"));
    expect(names.sort()).toEqual([
      "complete-pickle-completion-failed.command.json",
      "complete-pickle-completion.command.json",
      "pickle-completion-notice.event.json",
      "pickle-completion-requested.event.json",
      "register-pickle-completion-holder.command.json",
    ]);
    for (const name of names) {
      const schema = name.endsWith(".event.json") ? EventEnvelopeSchema : CommandEnvelopeSchema;
      expect(() => schema.parse(fixture(name)), name).not.toThrow();
    }
  });

  it("never makes its holder a desktop client: only the Host holds it, and it is not a bridge capability", () => {
    expect(DESKTOP_BRIDGE_CAPABILITIES).not.toContain("pickleCompletion");
    expect(resolveClientProfile({ capabilities: ["pickleCompletion"] })).toBe("core");
  });

  it("carries both channels' flags in the request, a failure as a message, and a success as an answer with no message", () => {
    expect(EventEnvelopeSchema.parse(fixture("pickle-completion-requested.event.json"))).toMatchObject({ completionId: "session-001:8", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true });
    expect(CommandEnvelopeSchema.parse(fixture("complete-pickle-completion-failed.command.json"))).toMatchObject({ errorMessage: expect.any(String) });
    expect(CommandEnvelopeSchema.parse(fixture("complete-pickle-completion.command.json"))).not.toHaveProperty("errorMessage");
  });

  it("keeps the notice off core clients: a phone never gets a macOS banner", () => {
    expect(DESKTOP_ONLY_EVENT_TYPES.has("pickleCompletionNotice")).toBe(true);
  });
});
