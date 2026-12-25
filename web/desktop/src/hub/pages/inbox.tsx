import "@ui/hub/conversation/reading.css";
import "@ui/hub/inbox/inbox.css";
import type { JSX } from "preact";
import { useMemo } from "preact/hooks";
import { InboxPage, type InboxPageActions } from "@ui/hub/inbox/InboxPage";
import type { PostMeeting } from "@ui/hub/inbox/presentation";
import type { HubPageProps } from "@ui/hub/shell/registry";
import type { MeetingSummary } from "@src/domain/meeting";
import type { HubHost, HubPageModule } from "../host";
import { changeSetting, copyText, sayFailure, useWhole } from "../shared/home";
import { mailbox } from "../shared/mailbox";
import { useTopic } from "../topics";

const milliseconds = (text: string): number => Date.parse(text);
export function postMeeting({ title, status, autoRecord, briefingItemId, event }: MeetingSummary): PostMeeting {
  return {
    title, status, autoRecord, ...(briefingItemId === undefined ? {} : { briefingItemId }),
    ...(event ? { event: { title: event.title, start: milliseconds(event.start), ...(event.end === undefined ? {} : { end: milliseconds(event.end) }), ...(event.ref === undefined ? {} : { ref: event.ref }), ...(event.seriesRef === undefined ? {} : { seriesRef: event.seriesRef }) } } : {}),
  };
}

function actionsOf(host: HubHost): InboxPageActions {
  const { source, navigator } = host;
  return {
    mailbox: (event) => host.shared(mailbox).step(event),
    setArrivalNotices: (isOn) => void changeSetting(host, ["inbox", "arrivalNotices"], isOn),
    send: async (recipient, text, inboxItem) => (recipient.kind === "main" ? source.command("main.send", { text, inboxItem }) : source.command("session.send", { sessionId: recipient.sessionId, kind: "followUp", text, inboxItem })).then(({ ok }) => ok),
    openPickle: (id) => void host.openPickle(id),
    // The page shows the Meetings page next, which takes the request.
    openMeeting: (meetingId) => navigator.send({ type: "open", link: { kind: "meeting", target: { meetingId } } }),
    setAutoRecord: (meetingId, on) => void sayFailure(host, source.command("meeting.setAutoRecord", { meetingId, on })),
    excludeSeries: (seriesRef, title) => void sayFailure(host, source.command("meeting.setSeriesExcluded", { seriesRef, excluded: true, title })),
    openLink: host.openLink,
    openAttachment: (path, reveal) => {
      const itemId = host.shared(mailbox).state.peek().selectedId;
      if (itemId !== undefined) void sayFailure(host, source.command("mailbox.openAttachment", { itemId, path, reveal }));
    },
    copy: (text) => void copyText(host, text),
  };
}

function Inbox({ host, ...props }: HubPageProps & { host: HubHost }): JSX.Element {
  const actions = useMemo(() => actionsOf(host), []);
  const meetings = useWhole(host, "meetings")?.items;
  const byId = useMemo(() => Object.fromEntries((meetings ?? []).map((meeting) => [meeting.id, postMeeting(meeting)])), [meetings]);
  const rows = useTopic(host, "dock")?.rows;
  const livePickles = useMemo(() => new Set(Object.keys(rows ?? {})), [rows]);
  const { arrivalNotices = true } = (host.settings.value?.values.inbox ?? {}) as { arrivalNotices?: boolean };
  return <InboxPage {...props} data={{ mailbox: host.shared(mailbox).state.value, meetings: byId, livePickles, arrivalNotices }} actions={actions} />;
}

export const page: HubPageModule = (host) => ({ component: (props) => <Inbox {...props} host={host} />, ownsScrolling: true });
