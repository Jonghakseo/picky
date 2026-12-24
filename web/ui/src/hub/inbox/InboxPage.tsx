/** The inbox (`PickyHubInboxPage`): three tabs, the list of one, and the item that is open. */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { InboxItemSummary } from "@src/domain/inbox";
import { hubTokens } from "../../desktop/tokens/hub";
import { t } from "../../i18n";
import { HubTextLink } from "../components/buttons";
import { useHub } from "../components/environment";
import { confirm } from "../components/modal";
import { HubInlineStatus } from "../components/states";
import { HubSwitch } from "../components/toggles";
import { useWidth } from "../calendar/view/use-width";
import { inboxItemLink } from "../model/deep-link";
import type { HubPageProps } from "../shell/registry";
import { InboxEmptyState } from "./EmptyState";
import { ItemDetail } from "./ItemDetail";
import { ItemList, type RowActions } from "./ItemList";
import { INBOX_TABS, isNearLimit, itemOf, itemsIn, tabOf, UNDO_MS, visibleItems, type InboxTab, type Mailbox, type MailboxEvent } from "./mailbox";
import { emptyKind, isBriefing, recipientName, recipientOf, sourceText, topicItems, type PostMeeting, type Recipient } from "./presentation";

export interface InboxPageData {
  mailbox: Mailbox;
  /** The Host's meetings by id, for their briefings. */
  meetings: Readonly<Record<string, PostMeeting>>;
  /** Pickles in the dock: an archived one is not among them. */
  livePickles: ReadonlySet<string>;
  /** Whether an arrival shows in the dock for a moment (`inbox.arrivalNotices` of the app settings). */
  arrivalNotices: boolean;
}
export interface InboxPageActions {
  /** Steps the mailbox (`stepMailbox`) and sends its commands. */
  mailbox(event: MailboxEvent): void;
  setArrivalNotices(isOn: boolean): void;
  /** The user's words with the item they are about: its id and title, never its body. Resolves to false when they were not sent. */
  send(recipient: Recipient, text: string, about: { id: string; title: string }): Promise<boolean>;
  openPickle(id: string): void;
  openMeeting(id: string): void;
  setAutoRecord(meetingId: string, isOn: boolean): void;
  excludeSeries(seriesRef: string, title: string): void;
  openLink(url: string): void;
  /** In its own program, or shown in the file manager. */
  openAttachment(path: string, reveals: boolean): void;
  copy(text: string): void;
}
export interface InboxPageProps extends HubPageProps {
  data: InboxPageData;
  actions: InboxPageActions;
  /** The clock; tests stop it. */
  readNow?: () => number;
}

const { compactViewportWidth } = hubTokens.inboxContent;
/** `present(width:)` in PickyHubMeetingSeriesExclusion. */
const SERIES_DIALOG = 390;
const TAB_KEY: Record<InboxTab, string> = { scheduled: "hub.inbox.tab.scheduled", remaining: "hub.inbox.tab.remaining", done: "hub.inbox.tab.done" };

/**
 * Which item is open. Only a page in view chooses one by itself, because opening a new item marks it: what arrives while the user
 * is elsewhere stays new. A link to an item waits for the first list; an item that is not in it is gone.
 */
function useSelection({ isActive, navigator }: HubPageProps, mailbox: Mailbox, select: (id: string | undefined) => void): [InboxTab, (tab: InboxTab) => void] {
  const [tab, setTab] = useState<InboxTab>("remaining");
  const request = navigator.state.value.requests.inbox;
  useEffect(() => {
    if (!isActive) return;
    if (request) {
      const wanted = itemOf(mailbox, request.itemId);
      if (request.itemId !== undefined && !wanted && !mailbox.hasSnapshot) return;
      navigator.send({ type: "consume", page: "inbox", id: request.id });
      if (wanted) {
        setTab(tabOf(wanted.state));
        return select(wanted.id);
      }
    }
    const items = itemsIn(mailbox, tab);
    if (!items.some(({ id }) => id === mailbox.selectedId) && mailbox.selectedId !== items[0]?.id) select(items[0]?.id);
  }, [isActive, request?.id, mailbox, tab]);
  return [tab, setTab];
}

export function InboxPage({ isActive, navigator, data, actions, readNow = Date.now }: InboxPageProps): JSX.Element {
  const { modals, mainAgentName } = useHub();
  const { mailbox, meetings, livePickles } = data;
  const [page, width] = useWidth<HTMLDivElement>();
  const act = actions.mailbox;
  const [tab, setTab] = useSelection({ isActive, navigator }, mailbox, (id) => act({ type: "select", ...(id === undefined ? {} : { id }) }));
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [sending, setSending] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const now = readNow();

  const undoEnded = useRef(act);
  undoEnded.current = act;
  const removingId = mailbox.removing?.id;
  useEffect(() => {
    if (removingId === undefined) return;
    const timer = setTimeout(() => undoEnded.current({ type: "undoEnded" }), UNDO_MS);
    return () => clearTimeout(timer);
  }, [removingId]);

  const items = visibleItems(mailbox);
  const listed = itemsIn(mailbox, tab);
  const item = itemOf(mailbox, mailbox.selectedId);
  const meetingOf = ({ source }: InboxItemSummary): PostMeeting | undefined => (source.kind === "meeting" && source.meetingId !== undefined ? meetings[source.meetingId] : undefined);
  const sourceOf = (one: InboxItemSummary): string => sourceText(one, mainAgentName, meetingOf(one));
  // Selected first, so that the other tab keeps it and does not choose its own first item.
  const openItem = (id: string): void => {
    const target = itemOf(mailbox, id);
    if (!target) return;
    act({ type: "select", id });
    setTab(tabOf(target.state));
  };
  const rows: RowActions = {
    setDone: ({ id }, done) => act({ type: "setDone", id, done }), remove: ({ id }) => act({ type: "delete", id }), remind: ({ id }, at) => act({ type: "reschedule", id, at }), copyLink: ({ id }) => actions.copy(inboxItemLink(id)),
  };

  const send = async (about: InboxItemSummary): Promise<void> => {
    const text = (drafts[about.id] ?? "").trim();
    if (text === "" || sending !== undefined) return;
    const recipient = recipientOf(about.source, (id) => livePickles.has(id));
    setSending(about.id);
    setFailed(undefined);
    const isSent = await actions.send(recipient, text, { id: about.id, title: about.title }).catch(() => false);
    setSending(undefined);
    if (!isSent) return setFailed(about.id);
    setDrafts(({ [about.id]: _, ...rest }) => rest);
    if (recipient.kind === "pickle") actions.openPickle(recipient.sessionId);
    else navigator.send({ type: "showConversation" });
  };
  const canOpenSource = ({ source }: InboxItemSummary): boolean => {
    if (source.kind === "pickle") return source.sessionId !== undefined && livePickles.has(source.sessionId);
    return source.kind === "meeting" ? source.meetingId !== undefined && meetings[source.meetingId] !== undefined : ["main", "task", "cron"].includes(source.kind);
  };
  const openSource = (one: InboxItemSummary): void => {
    const { kind, sessionId, meetingId } = one.source;
    if (!canOpenSource(one)) return;
    if (kind === "pickle") actions.openPickle(sessionId!);
    else if (kind === "cron") navigator.send({ type: "show", page: "calendar" });
    else if (kind === "meeting") {
      actions.openMeeting(meetingId!);
      navigator.send({ type: "show", page: "meetings" });
    } else navigator.send({ type: "showConversation" });
  };
  const excludeSeries = (meeting: PostMeeting | undefined): void => {
    const { event } = meeting ?? {};
    if (event?.seriesRef === undefined) return;
    const { seriesRef, title } = event;
    confirm(modals, { width: SERIES_DIALOG, title: t("hub.meetings.series.exclude.confirm.title"), message: t("hub.meetings.series.exclude.confirm.message", title), confirmTitle: t("hub.meetings.series.exclude.confirm.action"), confirmRole: "primary", onConfirm: () => actions.excludeSeries(seriesRef, title) });
  };
  const detail = (one: InboxItemSummary): JSX.Element => {
    const meeting = meetingOf(one);
    const meetingId = one.source.meetingId;
    return (
      <ItemDetail
        key={one.id} item={one} topic={topicItems(one, items)} content={mailbox.loaded[one.id]} source={sourceOf(one)} now={now} recipient={recipientName(recipientOf(one.source, (id) => livePickles.has(id)), one.source, mainAgentName)} canOpenSource={canOpenSource(one)}
        {...(isBriefing(one, meeting) ? { briefing: { isPlanned: meeting!.status === "planned", autoRecord: meeting!.autoRecord === true, repeats: meeting!.event?.seriesRef !== undefined } } : {})}
        draft={drafts[one.id] ?? ""} isSending={sending === one.id} hasFailed={failed === one.id} onDraft={(text) => setDrafts((held) => ({ ...held, [one.id]: text }))}
        actions={{
          setDone: (done) => rows.setDone(one, done), remind: (at) => rows.remind(one, at), receiveNow: () => act({ type: "receiveNow", id: one.id }), openSource: () => openSource(one), copyLink: () => rows.copyLink(one), remove: () => rows.remove(one), send: () => void send(one), openItem,
          openLink: actions.openLink, openAttachment: actions.openAttachment, setAutoRecord: (isOn) => { if (meetingId !== undefined) actions.setAutoRecord(meetingId, isOn); }, excludeSeries: () => excludeSeries(meeting),
        }}
      />
    );
  };
  const empty = emptyKind(tab, items);
  return (
    <div ref={page} class="hin-page" data-compact={(width > 0 && width < compactViewportWidth) || undefined}>
      <header class="hb-page-header"><h1>{t("hub.nav.inbox")}</h1><p>{t("hub.inbox.subtitle")}</p></header>
      {items.length > 0 && (
        <>
          {isNearLimit(mailbox.usage) && <HubInlineStatus tone="warning" message={t("hub.inbox.usage.warning")} />}
          {mailbox.changeFailed && <HubInlineStatus tone="error" message={t("hub.inbox.error.change")} />}
          <div class="hin-tabs">
            {INBOX_TABS.map((one) => <button key={one} type="button" class="hb-focus" aria-pressed={one === tab} onClick={() => setTab(one)}>{t(TAB_KEY[one], itemsIn(mailbox, one).length)}</button>)}
            <span>{t("hub.inbox.arrivalNotices")}</span><HubSwitch label={t("hub.inbox.arrivalNotices")} size="small" isOn={data.arrivalNotices} onChange={actions.setArrivalNotices} />
          </div>
        </>
      )}
      {listed.length === 0 ? <InboxEmptyState empty={empty} now={now} onOpenNext={({ id }) => openItem(id)} /> : (
        <div class="hb-card hin-browser">
          <ItemList key={tab} items={listed} selectedId={mailbox.selectedId} label={t(TAB_KEY[tab], listed.length)} now={now} sourceOf={sourceOf} canRemind={(one) => one.state !== "done" && !isBriefing(one, meetingOf(one))} onSelect={(id) => act({ type: "select", id })} actions={rows} />
          {item && detail(item)}
        </div>
      )}
      {mailbox.removing && <div class="hb-card hin-undo" role="status"><span>{t("hub.inbox.deleted")}</span><HubTextLink title={t("hub.inbox.undo")} onPress={() => act({ type: "undo" })} /></div>}
    </div>
  );
}
