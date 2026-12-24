/** What the Hub's Meetings, Calendar, Inbox, and Conversation pages watch besides the conversation itself. */
import type { InboxItemSummary, InboxUsage } from "@src/domain/inbox";
import type { MeetingDetail } from "@src/domain/meeting";
import type { MainDelegationDecision } from "@src/features/main-tasks/schema";
import type { HostFrame } from "../host/host-client";
import type { CronJobsSnapshot, HandedPicklesState, HubHomeTopicStates, MailboxState, MeetingState, MeetingTopic } from "../page/protocol";
import { HostList } from "../topics/first-of";
import { Meetings } from "./meetings";
import { metaOf, type HeldSession } from "./sessions";

export type HubHomeTopic = keyof HubHomeTopicStates | MeetingTopic;

const MAILBOX_SHARE = { bytes: 384 * 1024, count: 600 };

export interface HubHomeHandlers {
  onChanged(topic: HubHomeTopic): void;
  isWatched(topic: HubHomeTopic): boolean;
  readMeeting(meetingId: string): Promise<MeetingDetail>;
  decisions(): readonly MainDelegationDecision[];
  session(sessionId: string): HeldSession | undefined;
}

export class HubHome {
  readonly meetings: Meetings;
  private mailbox = new HostList<InboxItemSummary>(MAILBOX_SHARE);
  private mailboxRevision = -1;
  private usage: InboxUsage | null = null;
  private cron: CronJobsSnapshot | null = null;

  constructor(private readonly handlers: HubHomeHandlers) {
    this.meetings = new Meetings({
      onChanged: (topic) => handlers.onChanged(topic),
      read: (meetingId) => handlers.readMeeting(meetingId),
      isOpen: (meetingId) => handlers.isWatched(`meeting/${meetingId}`),
    });
  }

  static owns(topic: string): topic is HubHomeTopic {
    return /^(meetings|mailbox|cronJobs|handedPickles|meeting\/.+)$/.test(topic);
  }

  read(topic: HubHomeTopic): HubHomeTopicStates[keyof HubHomeTopicStates] | MeetingState {
    switch (topic) {
      case "meetings": return this.meetings.state();
      case "mailbox": return this.mailboxState();
      case "cronJobs": return { snapshot: this.cron };
      case "handedPickles": return this.handedPickles();
      default: return this.meetings.detail(topic.slice("meeting/".length));
    }
  }

  /** Somebody looks at a topic nobody looked at before. */
  watched(topic: HubHomeTopic): void {
    if (topic.startsWith("meeting/")) this.meetings.opened(topic.slice("meeting/".length));
  }

  mailboxPage(from: number) {
    return this.mailbox.page(from);
  }

  /** Looks at every frame and takes none away: the dock's news read the inbox too. */
  receive(frame: HostFrame): void {
    this.meetings.receive(frame);
    switch (frame.type) {
      case "inboxSnapshot": return this.replaceMailbox(frame as HostFrame & { revision: number; items: InboxItemSummary[]; usage: InboxUsage });
      case "cronJobsSnapshot": {
        const { state, jobs, folder } = frame as HostFrame & CronJobsSnapshot;
        this.cron = { state, jobs, folder };
        return this.handlers.onChanged("cronJobs");
      }
      case "mainTasksUpdated": return this.handlers.onChanged("handedPickles");
    }
  }

  sessionChanged(): void {
    this.handlers.onChanged("handedPickles");
  }

  disconnected(): void {
    this.meetings.disconnected();
    this.mailbox = new HostList<InboxItemSummary>(MAILBOX_SHARE);
    this.mailboxRevision = -1;
    this.usage = null;
    this.handlers.onChanged("mailbox");
  }

  private replaceMailbox({ revision, items, usage }: { revision: number; items: InboxItemSummary[]; usage: InboxUsage }): void {
    if (revision < this.mailboxRevision) return;
    this.mailboxRevision = revision;
    this.mailbox.replace(items);
    this.usage = usage;
    this.handlers.onChanged("mailbox");
  }

  private mailboxState(): MailboxState {
    return { loaded: this.mailboxRevision >= 0, revision: this.mailboxRevision, items: this.mailbox.page(), usage: this.usage };
  }

  private handedPickles(): HandedPicklesState {
    const pickles: HandedPicklesState["pickles"] = {};
    for (const { pickle } of this.handlers.decisions()) {
      const session = pickle?.sessionId === undefined ? undefined : this.handlers.session(pickle.sessionId);
      const meta = session && metaOf(session);
      if (!meta) continue;
      const { id, title, status, lastSummary, archived, notifyMacOSOnCompletion } = meta;
      pickles[id] = { title, status, ...(lastSummary === undefined ? {} : { lastSummary }), archived: archived === true, notifies: notifyMacOSOnCompletion === true };
    }
    return { pickles };
  }
}
