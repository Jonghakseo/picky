/** The Meetings page. `&meetings` in the address fills it. */
import type { JSX } from "preact";
import "../../src/hub/meetings/meetings.css";
import { MeetingsPage } from "../../src/hub/meetings/MeetingsPage";
import { confirmSeriesExclusion } from "../../src/hub/meetings/view/confirmations";
import type { HubPageProps, HubPageRegistry } from "../../src/hub/shell/registry";
import { changeMeeting, changeMeetings, host, material, meetings, meetingsActions, PERSONAS, playback, player } from "./meetings-fixture";
import { expose } from "./expose";

expose({ meetings, changeMeeting, changeMeetings, meetingHost: host, material, PERSONAS, player, confirmSeriesExclusion });

const Meetings = (props: HubPageProps): JSX.Element => <MeetingsPage {...props} data={meetings.value} actions={meetingsActions} playback={playback} />;
export const meetingsScenes: HubPageRegistry = { meetings: { component: Meetings, ownsScrolling: true } };
