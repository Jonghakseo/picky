/** The Dashboard, Conversation, Inbox, Guides and Calendar pages, and the dialog of the subagent roles. */
import type { JSX } from "preact";
import "../../src/hub/calendar/calendar.css";
import { CalendarPage } from "../../src/hub/calendar/CalendarPage";
import type { HubPageProps, HubPageRegistry } from "../../src/hub/shell/registry";
import { calendar, calendarActions, calendarNow, changeCalendar, fullCalendar } from "./home-calendar";

Object.assign(globalThis, { calendar, calendarNow, changeCalendar, fullCalendar });

const Calendar = (props: HubPageProps): JSX.Element => <CalendarPage {...props} data={calendar.value} actions={calendarActions} readNow={() => calendarNow.value} />;

export const homePageScenes: HubPageRegistry = { calendar: { component: Calendar } };
export const homePartScenes: Record<string, () => JSX.Element> = {};
