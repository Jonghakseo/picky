/** The Meetings page. `&meetings` in the address fills it. */
import type { JSX } from "preact";
import "../../src/hub/meetings/meetings.css";
import { MeetingsPage } from "../../src/hub/meetings/MeetingsPage";
import { confirmSeriesExclusion } from "../../src/hub/meetings/view/confirmations";
import type { HubPageProps, HubPageRegistry } from "../../src/hub/shell/registry";
import { changeMeeting, changeMeetings, host, material, meetings, meetingsActions, PERSONAS, playback, player } from "./meetings-fixture";
import { SYMBOLS } from "../../src/icon/symbols.generated";
import type { GlyphDrawing } from "../../src/icon/Glyph";
import { expose } from "./expose";

/** Whether an icon on the page is the drawing of this symbol, in any of its sizes. */
function isSymbol(icon: SVGElement | null, name: keyof typeof SYMBOLS): boolean {
  const drawn = [...(icon?.querySelectorAll("path") ?? [])].map((path) => path.getAttribute("d")).join();
  const { regular, filled }: GlyphDrawing = SYMBOLS[name];
  return drawn !== "" && Object.values(regular ?? filled ?? {}).some((paths) => paths.join() === drawn);
}

expose({ meetings, changeMeeting, changeMeetings, meetingHost: host, material, PERSONAS, player, confirmSeriesExclusion, isSymbol });

const Meetings = (props: HubPageProps): JSX.Element => <MeetingsPage {...props} data={meetings.value} actions={meetingsActions} playback={playback} />;
export const meetingsScenes: HubPageRegistry = { meetings: { component: Meetings, ownsScrolling: true } };
