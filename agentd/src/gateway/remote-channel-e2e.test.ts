/**
 * A main turn that a phone or a messenger started says so on the events a desktop client shows and speaks (`remoteChannel`), and a turn
 * of the desktop does not. Over real sockets (`__tests__/remote-turn-stack.ts`), with a client that registered as a desktop.
 */
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PROTOCOL_VERSION, type PickyContextPacket } from "../protocol.js";
import { connectSocket, mainContext, RemoteTurnStack, until, type Frame, type MainHandle, type SocketClient } from "./__tests__/remote-turn-stack.js";

/** The events a desktop client shows or speaks a main turn with. */
const TURN_EVENTS = new Set([
  "quickReply", "mainTurnSettled", "mainNarrationChunk", "mainVisualNarrationSegmentPrepared", "mainVisualNarrationSegmentSentence",
  "mainVisualNarrationSegmentCommitted", "pointerOverlayRequested", "annotationOverlayRequested",
]);

let stack: RemoteTurnStack;
let desktop: SocketClient;

beforeAll(async () => {
  stack = await RemoteTurnStack.start();
  desktop = await connectSocket(stack.hostUrl);
  desktop.send({ id: "register", protocolVersion: PROTOCOL_VERSION, type: "registerAppCapabilities", capabilities: ["sessionProjectionV2"], profile: "desktop" });
  await until(() => desktop.frames.some((frame) => frame.type === "ack" && frame.commandId === "register"), "the desktop client registered");
}, 60_000);

afterAll(async () => {
  desktop?.close();
  await stack?.stop();
});

/** Starts a main turn, lets the agent answer, and gives the turn's events as the desktop client got them. */
async function turnEvents(start: () => unknown, answer: (main: MainHandle) => unknown, last: string): Promise<Frame[]> {
  const from = desktop.frames.length;
  await stack.turn(start, answer);
  const events = () => desktop.frames.slice(from).filter((frame) => TURN_EVENTS.has(frame.type));
  await until(() => events().some((frame) => frame.type === last && frame.isFinal !== false), `${last} arrived`);
  return events();
}

const typed = (packet: PickyContextPacket) => () => desktop.send({ id: `route-${packet.id}`, protocolVersion: PROTOCOL_VERSION, type: "routeTask", context: packet });
const channels = (events: Frame[]) => Object.fromEntries(events.map((event) => [event.type, "remoteChannel" in event ? event.remoteChannel : null]));

it.each([
  ["the phone", () => stack.fromPhone(), "phone"],
  ["Telegram", () => stack.fromTelegram(), "telegram"],
  ["the desktop", typed(mainContext("typed-1")), null],
])("marks what %s started, and only that, on the spoken reply, the overlay and the end of a silent turn", async (_name, start, channel) => {
  const spoken = await turnEvents(start, async (main) => {
    await stack.supervisor.requestAnnotationOverlay({ mode: "clear", annotations: [] });
    main.say("첫 문장이에요. 둘째 문장이에요.");
  }, "quickReply");
  expect(channels(spoken)).toEqual({ annotationOverlayRequested: channel, mainNarrationChunk: channel, quickReply: channel });
  const silent = await turnEvents(start, (main) => main.endTurn(), "mainTurnSettled");
  expect(channels(silent)).toEqual({ mainTurnSettled: channel });
});

// The gateway never attaches a screen, so its turns prepare no visual. A remote context that has one all the same must not reach the desktop unmarked.
it.each([
  ["a remote context", ["remote=true"], "phone"],
  ["a desktop context", [], null],
])("marks every drawing and its narration for %s with a screenshot", async (_name, warnings, channel) => {
  const screenshot = { id: "shot", label: "cursor screen", path: join(stack.root, "shot.jpg"), screenId: "screen-1", bounds: { x: 0, y: 0, width: 800, height: 600 }, screenshotWidthInPixels: 800, screenshotHeightInPixels: 600, isCursorScreen: true };
  const events = await turnEvents(typed(mainContext(`screen-${warnings.length}`, { warnings, screenshots: [screenshot] })), async (main) => {
    await stack.supervisor.requestPointerOverlay({ x: 50, y: 50 });
    await stack.supervisor.requestAnnotationOverlay({ mode: "append", annotations: [{ id: "a", shape: "rect", x: 1, y: 2, w: 30, h: 40 }] });
    main.say("먼저 볼게요. [RECT: x=10 y=20 w=100 h=40] 여기예요. 눌러 보세요.");
  }, "quickReply");
  expect(channels(events)).toEqual(Object.fromEntries([...TURN_EVENTS].filter((type) => type !== "mainTurnSettled").map((type) => [type, channel])));
});
