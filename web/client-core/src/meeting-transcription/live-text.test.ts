import { describe, expect, it } from "vitest";
import { MeetingCommandSchema } from "@src/host/meeting-protocol";
import { PROTOCOL_VERSION } from "@src/protocol-base";
import { FakeClock } from "../voice/testing/fake-clock";
import { reportLiveText, type LiveLine, type ReportedLine } from "./live-text";

function recording() {
  const clock = new FakeClock();
  const world = { clock, lines: [] as LiveLine[], isWanted: true, reports: [] as (readonly ReportedLine[])[], stop: () => {} };
  let id = 0;
  const say = (text: string, isFinal = true): void => { world.lines = [...world.lines, { id: id++, atMs: clock.now() * 1_000, speaker: "them" as const, text, isFinal }].slice(-50); };
  world.stop = reportLiveText({ clock, lines: () => world.lines, isWanted: () => world.isWanted, report: (lines) => world.reports.push(lines) });
  return { world, say, sent: () => world.reports.map((lines) => lines.map(({ text }) => text)) };
}

describe("live words for the Host", () => {
  // parity: P17-041
  it("go out every two minutes, each settled line once", async () => {
    const { world, say, sent } = recording();
    say("one");
    await world.clock.pass(110);
    say("two");
    say("still changing", false);
    expect(sent()).toEqual([]);
    await world.clock.pass(10);
    expect(world.reports).toEqual([[{ atMs: 0, speaker: "them", text: "one" }, { atMs: 110_000, speaker: "them", text: "two" }]]);
    await world.clock.pass(200);
    expect(sent()).toHaveLength(1);
    say("three");
    await world.clock.pass(20);
    expect(sent().at(-1)).toEqual(["three"]);
    say("four");
    world.stop();
    await world.clock.pass(300);
    expect(sent()).toHaveLength(2);
  });

  // parity: P17-041
  it("go out at the next look once forty wait, before the first falls out of the view, and within what the Host takes", async () => {
    const { world, say, sent } = recording();
    for (let index = 0; index < 39; index += 1) say(`${index}`);
    await world.clock.pass(20);
    expect(sent()).toEqual([]);
    say(`${"가".repeat(1_999)}😀`);
    await world.clock.pass(20);
    expect(sent()[0]).toHaveLength(40);
    expect(MeetingCommandSchema.safeParse({ id: "c", protocolVersion: PROTOCOL_VERSION, type: "reportMeetingLiveText", meetingId: "m_1", generation: 1, lines: world.reports[0] }).error).toBeUndefined();
    expect(sent()[0]!.at(-1)).toBe("가".repeat(1_999));
  });

  // parity: P17-042
  it("stay here while the setting is off, and then start from those still in the view", async () => {
    const { world, say, sent } = recording();
    world.isWanted = false;
    for (let index = 0; index < 60; index += 1) say(`${index}`);
    await world.clock.pass(300);
    expect(sent()).toEqual([]);
    world.isWanted = true;
    await world.clock.pass(20);
    expect(sent()).toEqual([Array.from({ length: 50 }, (_, index) => `${index + 10}`)]);
  });
});
