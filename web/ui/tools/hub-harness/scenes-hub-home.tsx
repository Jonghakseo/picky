/** The Dashboard, Conversation, Inbox, Guides and Calendar pages, and the dialog of the subagent roles. */
import type { JSX } from "preact";
import "../../src/hub/calendar/calendar.css";
import "../../src/hub/guides/guides.css";
import "../../src/hub/dashboard/dashboard.css";
import "../../src/hub/conversation/reading.css";
import "../../src/hub/conversation/conversation.css";
import "../../src/hub/inbox/inbox.css";
import { CalendarPage } from "../../src/hub/calendar/CalendarPage";
import { ConversationPage } from "../../src/hub/conversation/ConversationPage";
import { DashboardPage } from "../../src/hub/dashboard/DashboardPage";
import { GuidesPage } from "../../src/hub/guides/GuidesPage";
import { InboxPage } from "../../src/hub/inbox/InboxPage";
import type { HubPageProps, HubPageRegistry } from "../../src/hub/shell/registry";
import { calendar, calendarActions, calendarNow, changeCalendar, fullCalendar } from "./home-calendar";
import { changeDashboard, dashboard, dashboardActions, fullDashboard, guides, mediaUrl } from "./home-dashboard";
import { answersConversation, changeConversation, conversation, conversationActions, draft, longConversation } from "./home-conversation";
import { answersInbox, changeInbox, fillInbox, inbox, inboxActions, inboxItems } from "./home-inbox";
import { expose } from "./expose";

expose({ conversation, changeConversation, answersConversation, longConversation, draft, inbox, inboxActions, changeInbox, fillInbox, inboxItems, answersInbox, calendar, calendarNow, changeCalendar, fullCalendar, dashboard, changeDashboard, fullDashboard, guides });

const Calendar = (props: HubPageProps): JSX.Element => <CalendarPage {...props} data={calendar.value} actions={calendarActions} readNow={() => calendarNow.value} />;
const Guides = (props: HubPageProps): JSX.Element => <GuidesPage {...props} guides={guides.value} mediaUrl={mediaUrl} />;
/** The Statistics and Plugins packages draw these; here they only take their place. */
const dashboardParts = {
  habit: () => <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: "16px", height: "200px" }}><div class="hb-card" /><div class="hb-card" /></div>,
  medalDisc: () => <span style={{ width: "44px", height: "44px", borderRadius: "50%", background: "var(--fill)" }} />,
  pluginDetail: (id: string, close: () => void) => <div style={{ padding: "20px" }}><button type="button" id="plugin-detail" onClick={close}>{id}</button></div>,
};
const Dashboard = (props: HubPageProps): JSX.Element => <DashboardPage {...props} data={dashboard.value} actions={dashboardActions} parts={dashboardParts} mediaUrl={mediaUrl} readNow={() => calendarNow.value} />;
const Inbox = (props: HubPageProps): JSX.Element => <InboxPage {...props} data={inbox.value} actions={inboxActions} readNow={() => calendarNow.value} />;
const Conversation = (props: HubPageProps): JSX.Element => <ConversationPage {...props} data={conversation.value} actions={conversationActions} draft={draft} readNow={() => calendarNow.value} />;

export const homePageScenes: HubPageRegistry = { conversation: { component: Conversation, ownsScrolling: true }, inbox: { component: Inbox, ownsScrolling: true }, calendar: { component: Calendar }, guides: { component: Guides }, dashboard: { component: Dashboard } };
export const homePartScenes: Record<string, () => JSX.Element> = {};
