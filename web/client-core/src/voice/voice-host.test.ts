/** The runtime with client-core's own Host connection and topics, against a Host on a socket. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostClient } from "../host/host-client";
import { registrationFor } from "../host/registration";
import { silentLog } from "../log";
import type { Topic } from "../page/protocol";
import { FakeHost, until } from "../testing/fake-host";
import type { TopicMessage } from "../topics/topic-hub";
import { TopicHub } from "../topics/topic-hub";
import { overlayTopic } from "./overlay-state";
import { VoiceWorld } from "./testing/voice-world";
import { VoiceHostLink } from "./voice-host";

let host: FakeHost;
let client: HostClient;
let world: VoiceWorld;
let hub: TopicHub;

beforeEach(async () => {
  host = await FakeHost.start();
  client = new HostClient({
    supportDir: host.supportDir,
    registration: () => registrationFor({ presenter: true }),
    verifyHost: async () => true,
    handlers: { onStatus: (status) => world.runtime.connectionChanged(status === "connected"), onRegistering: () => {}, onFrame: (frame) => world.runtime.receive(frame) },
  });
  hub = new TopicHub((topic) => world.runtime.overlay(topic.slice("overlay/".length)));
  // The page protocol does not name this topic yet.
  world = new VoiceWorld({ host: new VoiceHostLink(client, silentLog), overlayChanged: () => hub?.touch(overlayTopic("main") as Topic) });
});
afterEach(async () => {
  client.stop();
  hub.stop();
  await host.stop();
});

async function connect(): Promise<void> {
  client.start();
  await until("the runtime told its speech setting", () => host.commandsOf("setMainAgentTTSEnabled").length === 1);
}

it("sends a spoken request and publishes its answer as patches of the overlay", async () => {
  await connect();
  const messages: TopicMessage[] = [];
  hub.subscribe(overlayTopic("main") as Topic, (message) => void messages.push(message));
  await world.say("안녕");
  await until("the request arrived", () => host.commandsOf("routeTask").length === 1);
  const { id: contextId } = host.commandsOf("routeTask")[0].context as { id: string };
  // The abort of the turn before leaves first.
  expect(host.commands.map(({ type }) => type).slice(-2)).toEqual(["abortMainAgent", "routeTask"]);
  host.broadcast({ type: "mainNarrationChunk", contextId, text: "안녕하세요.", originSource: "voice" });
  await until("the reply sounds", () => world.voice.spoken.length === 1);
  await until("the page has it", () => messages.length > 1 && JSON.stringify(messages.at(-1)).includes("안녕하세요."));
  expect(messages[0]).toMatchObject({ type: "snapshot", topic: "overlay/main", state: { cursor: "idle", bubble: { text: "picky-agentd connected" } } });
  expect(messages.slice(1).every(({ type }) => type === "patch")).toBe(true);
});

describe("a command", () => {
  it("without a connection fails at once", async () => {
    await world.say("안녕");
    expect(world.overlay.bubble?.text).toBe("I captured that, but the local agent client is not ready yet.");
  });

  it("that the Host refuses after it left ends the turn", async () => {
    host.answer = (command, reply) => {
      if (command.type !== "routeTask") return undefined;
      reply({ type: "error", commandId: command.id, code: "failed", message: "no model" });
      return "handled";
    };
    await connect();
    await world.say("안녕");
    await until("the refusal shows", () => world.overlay.bubble?.text === "no model");
    expect(world.overlay.isTurnInFlight).toBe(false);
  });

  // parity: P13-090
  it("to a Pickle that stays silent counts as taken after a second", async () => {
    host.answer = ({ type }) => (type === "followUp" ? "handled" : undefined);
    await connect();
    expect(await world.runtime.submitText("하나", { isQuickInput: true, sessionId: "asleep" })).toEqual({ isDelivered: true });
  });

  it("whose connection breaks is not taken", async () => {
    host.answer = ({ type }) => (type === "followUp" ? "handled" : undefined);
    await connect();
    const outcome = world.runtime.submitText("하나", { isQuickInput: true, sessionId: "asleep" });
    await until("it arrived", () => host.commandsOf("followUp").length === 1);
    host.dropClients();
    expect(await outcome).toMatchObject({ isDelivered: false });
  });
});
