import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { afterEach, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION, type EventEnvelope } from "./protocol.js";
import { MockRuntime } from "./runtime/mock-runtime.js";
import { AgentdServer } from "./server.js";
import { SessionStore } from "./session-store.js";
import { SessionSupervisor } from "./session-supervisor.js";
import { mockMeetingNotesCompleter } from "./features/meeting-notes/mock-completer.js";
import { MeetingNotesService } from "./features/meeting-notes/summary-service.js";

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function start(withSummarizer: boolean) {
  const root = await mkdtemp(join(tmpdir(), "picky-meeting-notes-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const supervisor = new SessionSupervisor(new MockRuntime(), new SessionStore(join(root, "sessions")));
  await supervisor.load();
  const server = new AgentdServer({
    port: 0, token: "test-token", supervisor,
    ...(withSummarizer ? { meetingNotes: new MeetingNotesService({ completer: mockMeetingNotesCompleter }) } : {}),
  });
  const port = await server.start();
  cleanups.push(() => server.stop());
  return port;
}

async function connect(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}?token=test-token`);
  const events: EventEnvelope[] = [];
  ws.on("message", (data) => { events.push(JSON.parse(data.toString()) as EventEnvelope); });
  await once(ws, "open");
  await vi.waitFor(() => expect(events.some((event) => event.type === "hello")).toBe(true));
  cleanups.push(() => ws.close());
  return {
    events,
    send: (command: Record<string, unknown>) => ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...command })),
    result: () => vi.waitFor(() => {
      const found = events.find((event) => event.type === "meetingSummaryResult");
      if (!found) throw new Error("no meetingSummaryResult yet");
      return found;
    }),
  };
}

const ASK = {
  id: "cmd-1", type: "summarizeMeetingTranscript", meetingId: "meeting-1", title: "Sync", attendees: ["Minji Kim"], keptActions: [],
  transcript: "[00:05] me: hi\n[02:10] them: action: send the deck",
};

it("answers the daemon's summarize command to the asking connection only", async () => {
  const port = await start(true);
  const host = await connect(port);
  const other = await connect(port);
  host.send(ASK);
  expect(await host.result()).toMatchObject({
    type: "meetingSummaryResult", commandId: "cmd-1", ok: true,
    result: { actions: [{ title: "send the deck", owner: "unknown", evidenceMs: 130_000 }] },
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(other.events.some((event) => event.type === "meetingSummaryResult")).toBe(false);
});

it("says so when this daemon has no summarizer, instead of leaving the Host waiting", async () => {
  const port = await start(false);
  const host = await connect(port);
  host.send(ASK);
  expect(await host.result()).toMatchObject({ commandId: "cmd-1", ok: false, error: expect.stringContaining("not available") });
});
