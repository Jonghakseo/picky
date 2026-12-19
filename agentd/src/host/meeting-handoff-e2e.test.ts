/**
 * A meeting action handed to a Pickle, through a real Host (mock runtime that ends every turn). The Pickle is a child daemon of its
 * own, and its finishing is what ends the action (`MeetingActions.pickleCompleted`). Nothing here turns a completion notification
 * on: a new Pickle's two notifications are off by default, and the action has to end all the same, in a way a client that already
 * holds the meeting can see. No app is involved: the client is a Node peer registered the way the app is.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startRealHost, type Frame, type Peer, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

type Action = { number: number; title: string; status: string; pickleSessionId?: string };
type Detail = { id: string; status: string; updatedAt: string; actions: Action[] };
type Summary = { id: string; updatedAt: string; actionCounts: { running: number; done: number } };

async function meetingCommand(peer: Peer, command: Record<string, unknown>): Promise<Frame> {
  const reply = await peer.requestRaw(command, 60_000);
  if (reply.type !== "meetingCommandResult") throw new Error(`${String(command.type)} failed: ${JSON.stringify(reply)}`);
  return reply;
}

async function later<T>(check: () => T | Promise<T>, ms = 60_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((done) => setTimeout(done, 50));
    }
  }
}

/** The meeting as the snapshots the client was sent show it, oldest first. */
function summaries(peer: Peer, meetingId: string): Summary[] {
  return peer.frames
    .filter((frame) => frame.type === "meetingsSnapshot")
    .flatMap((frame) => (frame.meetings as Summary[]).filter((meeting) => meeting.id === meetingId));
}

describe("a meeting action handed to a Pickle under a real Host", () => {
  it("ends done when its Pickle finishes with both completion notifications off, and tells the clients the meeting changed", async () => {
    host = await startRealHost({ env: { PICKY_AGENTD_MOCK_COMPLETE_TURNS: "1" } });
    const app = await host.open();
    await app.request({ type: "registerAppCapabilities", capabilities: ["sessionProjectionV2", "meetings"], profile: "desktop" }, 60_000);

    const transcript = path.join(host.supportDir, "weekly.txt");
    await writeFile(transcript, "[00:00] Doki: I will write the refund notice draft today.\n[00:05] Pico: Thanks.\n");
    const imported = await meetingCommand(app, { type: "importMeeting", path: transcript, title: "Weekly" });
    const meetingId = (imported.meeting as Detail).id;
    await later(async () => {
      expect(((await meetingCommand(app, { type: "getMeeting", meetingId })).meeting as Detail).status).toBe("ready");
    }, 90_000);
    const added = await meetingCommand(app, { type: "addMeetingAction", meetingId, title: "Write the refund notice draft" });
    const number = (added.actions as Action[]).find((action) => action.title === "Write the refund notice draft")!.number;

    // The command names no notification, as the app's hand-off does not: the Pickle gets the new-Pickle defaults, both off.
    const handed = await meetingCommand(app, { type: "handOffMeetingActions", meetingId, numbers: [number], mode: "each", cwd: host.supportDir });
    const handedMeeting = handed.meeting as Detail;
    // The Host answers the hand-off once every client shows the new Pickle, and the Pickle's short turn can end before that.
    const handedStatus = handedMeeting.actions.find((action) => action.number === number)?.status;
    expect(["running", "done"]).toContain(handedStatus);

    const done = await later(async () => {
      const detail = (await meetingCommand(app, { type: "getMeeting", meetingId })).meeting as Detail;
      expect(detail.actions.find((action) => action.number === number)).toMatchObject({ status: "done" });
      return detail;
    });

    // A client reads a meeting's detail again only when its `updatedAt` moved (the app's `PickyMeetingHUDController.ensureDetail`),
    // so a card left open would keep showing the action as running if the meeting kept its time.
    if (handedStatus === "running") expect(Date.parse(done.updatedAt)).toBeGreaterThan(Date.parse(handedMeeting.updatedAt));
    const last = await later(() => {
      const latest = summaries(app, meetingId).at(-1);
      expect(latest?.actionCounts).toMatchObject({ running: 0, done: 1 });
      return latest!;
    });
    expect(last.updatedAt).toBe(done.updatedAt);
  }, 300_000);
});
