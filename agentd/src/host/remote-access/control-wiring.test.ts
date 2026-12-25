import { expect, it } from "vitest";
import { PROTOCOL_VERSION } from "../../protocol-base.js";
import { CommandEnvelopeSchema, type PickyContextPacket } from "../../protocol.js";
import type { HubRequest } from "../../remote/hub-protocol.js";
import type { RemoteMainInput } from "./control.js";
import { computerName, runHubRequest } from "./control-wiring.js";

/** What reached the primary and what the windows were told, in order. */
async function run(request: HubRequest, failure?: string): Promise<{ steps: (["window", RemoteMainInput] | ["primary", Record<string, unknown>])[]; error?: unknown }> {
  const steps: (["window", RemoteMainInput] | ["primary", Record<string, unknown>])[] = [];
  const primary = async (body: Record<string, unknown>): Promise<void> => {
    steps.push(["primary", CommandEnvelopeSchema.parse({ id: "c1", protocolVersion: PROTOCOL_VERSION, ...body }) as unknown as Record<string, unknown>]);
    if (failure !== undefined) throw new Error(failure);
  };
  try {
    await runHubRequest(primary, request, (input) => steps.push(["window", input]));
    return { steps };
  } catch (error) {
    return { steps, error };
  }
}

// parity: P24-033, P24-034
it("tells the windows which turn is a phone's before the primary starts it, with the messenger, the quoted message, and nothing from the screen", async () => {
  const replyTo = { role: "assistant" as const, excerpt: "Which branch?" };
  const { steps } = await run({ type: "main.send", text: " main \n", channel: "telegram", replyTo });
  expect(steps.map(([to]) => to)).toEqual(["window", "primary"]);
  const input = steps[0]![1] as RemoteMainInput;
  expect(input).toMatchObject({ text: "main", channel: "telegram" });
  const context = (steps[1]![1] as Record<string, unknown>).context as PickyContextPacket;
  expect(context).toMatchObject({ id: input.contextId, transcript: "main", screenshots: [], replyTo, warnings: ["remote=true", "channel=telegram"] });
});

// parity: P24-036
it("keeps the id a messenger chose for its turn", async () => {
  const { steps } = await run({ type: "main.send", text: "hi", contextId: "context-12345678" });
  expect(steps).toMatchObject([["window", { contextId: "context-12345678" }], ["primary", { type: "routeTask", context: { id: "context-12345678" } }]]);
});

// parity: P24-035
it("sends nothing for an empty message, and names each failure as the gateway knows it", async () => {
  expect(await run({ type: "main.send", text: "  " })).toMatchObject({ steps: [], error: { code: "invalid" } });
  expect(await run({ type: "main.abort" }, "The primary did not answer in time.")).toMatchObject({ error: { code: "timeout" } });
  expect(await run({ type: "main.new" }, "The Host is not connected to the primary.")).toMatchObject({ error: { code: "macOffline" } });
  expect(await run({ type: "main.abort" }, "Nothing runs.")).toMatchObject({ error: { code: "failed" } });
  // Both need the desktop client itself.
  for (const request of [{ type: "mac.presence" }, { type: "dictation.transcribe", filePath: "/tmp/a", mime: "audio/mp4" }] as const) expect((await run(request)).steps).toEqual([]);
});

// Not as on the Mac (contracts/windows-parity/differences.jsonl): P24-024
it("calls the computer by the name the user gave it", () => {
  expect(["DESKTOP-7Q2", "Minji-MacBook.local", "", "n".repeat(300)].map((name) => computerName(name, "darwin"))).toEqual(["DESKTOP-7Q2", "Minji-MacBook", "Mac", "n".repeat(200)]);
  expect(computerName("", "win32")).toBe("PC");
  expect(computerName()).not.toBe("");
});
