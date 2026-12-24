/** The Dashboard, Conversation, Inbox, Guides and Calendar pages, and the dialog of the subagent roles. */
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import "../../src/hub/calendar/calendar.css";
import "../../src/hub/guides/guides.css";
import "../../src/hub/dashboard/dashboard.css";
import "../../src/hub/conversation/reading.css";
import "../../src/hub/conversation/conversation.css";
import "../../src/hub/inbox/inbox.css";
import { CalendarPage } from "../../src/hub/calendar/CalendarPage";
import { ConversationPage } from "../../src/hub/conversation/ConversationPage";
import { DashboardPage, type DashboardParts } from "../../src/hub/dashboard/DashboardPage";
import { GuidesPage } from "../../src/hub/guides/GuidesPage";
import { InboxPage } from "../../src/hub/inbox/InboxPage";
import { GuideCard } from "../../src/hub/guides/GuidesPage";
import { PluginDialog } from "../../src/hub/plugins/view/PluginDialog";
import { HabitBlock } from "../../src/hub/statistics/HabitBlock";
import { Icon } from "../../src/icon/Icon";
import type { HubPageProps, HubPageRegistry } from "../../src/hub/shell/registry";
import { calendar, calendarActions, calendarNow, changeCalendar, fullCalendar, instructionsAnswer } from "./home-calendar";
import { changeDashboard, dashboard, dashboardActions, fullDashboard, guides, longGuide, mediaUrl, week } from "./home-dashboard";
import { answersConversation, changeConversation, conversation, conversationActions, draft, longConversation } from "./home-conversation";
import { answersInbox, changeInbox, fillInbox, inbox, inboxActions, inboxItems } from "./home-inbox";
import { pluginsModel } from "./hub-plugins-fixture";
import { GALLERY_NOW, gallerySnapshot } from "./statistics-fixture";
import { expose } from "./expose";


const Calendar = (props: HubPageProps): JSX.Element => <CalendarPage {...props} data={calendar.value} actions={calendarActions} readNow={() => calendarNow.value} />;
const Guides = (props: HubPageProps): JSX.Element => <GuidesPage {...props} guides={guides.value} mediaUrl={mediaUrl} />;
/**
 * The Statistics and Plugins packages' own parts. `.st-panel` carries the metals and the disc is not exported yet, so both are
 * written out here; its space above belongs to the tabs of that page.
 */
const dashboardParts: DashboardParts = {
  habit: () => <HabitBlock records={gallerySnapshot.records} now={GALLERY_NOW} week={week} />,
  medalDisc: ({ icon, tier }) => <span class="st-panel" style={{ padding: 0 }}><span class="st-disc" data-metal={tier} style={{ width: "44px", height: "44px" }}><Icon name={icon} size={22} /></span></span>,
  pluginDetail: (id, close) => <PluginDialog opened={pluginsModel.item(id)!} model={pluginsModel} onClose={close} />,
};
const Dashboard = (props: HubPageProps): JSX.Element => <DashboardPage {...props} data={dashboard.value} actions={dashboardActions} parts={dashboardParts} mediaUrl={mediaUrl} readNow={() => calendarNow.value} />;
const Inbox = (props: HubPageProps): JSX.Element => <InboxPage {...props} data={inbox.value} actions={inboxActions} readNow={() => calendarNow.value} />;
/** Off as while setup stands in the place of the pages. */
const isConversationDrawn = signal(true);
const Conversation = (props: HubPageProps): JSX.Element | null => (isConversationDrawn.value ? <ConversationPage {...props} data={conversation.value} actions={conversationActions} draft={draft} readNow={() => calendarNow.value} /> : null);

expose({ conversation, changeConversation, answersConversation, longConversation, draft, isConversationDrawn, inbox, inboxActions, changeInbox, fillInbox, inboxItems, answersInbox, calendar, calendarNow, changeCalendar, fullCalendar, instructionsAnswer, dashboard, changeDashboard, fullDashboard, guides });

export const homePageScenes: HubPageRegistry = { conversation: { component: Conversation, ownsScrolling: true }, inbox: { component: Inbox, ownsScrolling: true }, calendar: { component: Calendar }, guides: { component: Guides }, dashboard: { component: Dashboard } };
export const homePartScenes: Record<string, () => JSX.Element> = {
  /** `guide-card-130`: a long title and no picture. */
  guideCard: () => <div style={{ boxSizing: "border-box", width: "100vw", padding: "16px" }}><GuideCard guide={longGuide} mediaUrl={mediaUrl} onOpen={() => undefined} /></div>,
};
