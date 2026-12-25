/**
 * Runs in the page of a check (`panels-check.ts` bundles it): a recording's meetings with client-core's own memory of them, so the
 * dock's row and the card behave as in the app. The page itself may not import client-core.
 */
import { MeetingDesk } from "../../client-core/src/meetings/desk";
import type { CommandArgs, CommandName, CommandOutcome } from "../../client-core/src/page/protocol";
import type { RecordedSource } from "../src/page/source";

const { source } = (globalThis as unknown as { __picky: { source: RecordedSource } }).__picky;
{
  const desk = new MeetingDesk({ changed: () => source.set("meetingDesk", desk.state), notesReady: () => {} });
  source.subscribe("meetings", ({ meetings }) => desk.listed(meetings.items));
  source.subscribe("meetingLive", ({ call }) => desk.callChanged(call?.id));
  const send = source.command.bind(source);
  source.command = <N extends CommandName>(name: N, args: CommandArgs<N>): Promise<CommandOutcome<N>> => {
    const { meetingId, display, as } = args as { meetingId: string; display: string; as: "declined" };
    const run = ({ "meetingDesk.openCard": () => desk.openCard(meetingId, display), "meetingDesk.closeCard": () => desk.closeCard(), "meetingDesk.note": () => { desk.note(as, meetingId); desk.callChanged(meetingId.replace(/^call:/, "")); } } as Record<string, () => void>)[name];
    const outcome = send(name, args);
    if (!run) return outcome;
    run();
    return Promise.resolve({ ok: true, value: null } as CommandOutcome<N>);
  };
}
