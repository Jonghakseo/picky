/** The open item: where and when it came from, its body, the field to write back, and the buttons (`PickyHubInboxDetail`). */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { InboxAttachment, InboxItem, InboxItemSummary } from "@src/domain/inbox";
import { Icon, type SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubButton, HubGlyphButton, Spinner } from "../components/buttons";
import { isComposingKey } from "../components/fields";
import { HubInlineStatus } from "../components/states";
import { HubSwitch } from "../components/toggles";
import { Reading } from "../conversation/Reading";
import { PlacedPopover } from "../calendar/view/PlacedPopover";
import { useWrapMark } from "../calendar/view/use-fits";
import { ContextMenu, menuPlace, type MenuPlace } from "./ContextMenu";
import { latestArrived, metadata, openTitle, scheduledTime, sizeText, sourceIcon, stateAction, topicTime } from "./presentation";
import { ReminderMenu } from "./ReminderMenu";

/** What a briefing adds: its meeting's recording switch, and the way out of every later one. */
export interface BriefingPost {
  /** The meeting has not begun. */
  isPlanned: boolean;
  autoRecord: boolean;
  repeats: boolean;
}

export interface ItemDetailActions {
  setDone(done: boolean): void;
  remind(at: number): void;
  receiveNow(): void;
  openSource(): void;
  copyLink(): void;
  remove(): void;
  send(): void;
  openItem(id: string): void;
  openLink(url: string): void;
  openAttachment(path: string, reveals: boolean): void;
  setAutoRecord(isOn: boolean): void;
  excludeSeries(): void;
}

export interface ItemDetailProps {
  item: InboxItemSummary;
  /** Its topic, the newest first; only the item without one. */
  topic: readonly InboxItemSummary[];
  /** The body comes later than the rest. */
  content: InboxItem | undefined;
  source: string;
  now: number;
  /** Who gets what is written here. */
  recipient: string;
  /** The place it came from is still there. */
  canOpenSource: boolean;
  briefing?: BriefingPost;
  draft: string;
  isSending: boolean;
  hasFailed: boolean;
  onDraft: (text: string) => void;
  actions: ItemDetailActions;
}

const COPIED_MS = 1_500;

function TopicMenu({ topic, openId, now, onOpen }: { topic: readonly InboxItemSummary[]; openId: string; now: number; onOpen: (id: string) => void }): JSX.Element {
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <button ref={button} type="button" class="hin-topic hb-focus" aria-haspopup="dialog" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>{t("hub.inbox.topic.menu", topic.length)}<Icon name="chevron.down" size={10} /></button>
      {isOpen && (
        <PlacedPopover anchor={button} label={t("hub.inbox.topic.menu", topic.length)} onClose={() => setOpen(false)}>
          <div class="hin-topic-menu">
            {topic.map((item) => (
              <button key={item.id} type="button" class="hb-focus" aria-current={item.id === openId || undefined} data-state={item.state} onClick={() => { setOpen(false); if (item.id !== openId) onOpen(item.id); }}>
                <span class="hin-topic-check">{item.id === openId && <Icon name="checkmark" size={12} />}</span>
                <time>{topicTime(item, now)}</time>
                <span class="hin-topic-title">{item.title}</span>
                {item.state === "new" && <i role="img" aria-label={t("hub.inbox.row.new")} />}
                {item.state === "done" && <em>{t("hub.inbox.topic.state.done")}</em>}
                {item.state === "scheduled" && <em><Icon name="clock" size={11} />{t("hub.inbox.topic.state.scheduled")}</em>}
              </button>
            ))}
          </div>
        </PlacedPopover>
      )}
    </>
  );
}

function Attachment({ file, onOpen }: { file: InboxAttachment; onOpen: (path: string, reveals: boolean) => void }): JSX.Element {
  const [menu, setMenu] = useState<MenuPlace>();
  return (
    <>
      <button type="button" class="hb-card hin-file hb-focus" title={file.name} onClick={() => onOpen(file.path, false)} onContextMenu={(event) => setMenu(menuPlace(event))}>
        <Icon name="doc" size={15} />
        {/* Cut in the middle: the end of a name says what the file is. */}
        <span><strong><span>{file.name.slice(0, -10)}</span><span>{file.name.slice(-10)}</span></strong><em>{sizeText(file.size)}</em></span>
      </button>
      {menu && <ContextMenu place={menu} label={file.name} actions={[{ title: t("hub.inbox.attachment.reveal"), onSelect: () => onOpen(file.path, true) }]} onClose={() => setMenu(undefined)} />}
    </>
  );
}

function ContinueField({ recipient, draft, isSending, hasFailed, onDraft, onSend }: { recipient: string; draft: string; isSending: boolean; hasFailed: boolean; onDraft: (text: string) => void; onSend: () => void }): JSX.Element {
  const canSend = draft.trim() !== "" && !isSending;
  const label = t("hub.inbox.continue.placeholder", recipient);
  return (
    <div class="hin-continue">
      <div class="hb-field">
        <input type="text" autocomplete="off" aria-label={label} placeholder={label} value={draft} onInput={(event) => onDraft(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter" && !isComposingKey(event) && canSend) { event.preventDefault(); onSend(); } }} />
        <button type="button" class="hin-send hb-focus" disabled={!canSend} aria-label={t("hub.inbox.continue.send")} title={t("hub.inbox.continue.send")} onClick={onSend}>{isSending ? <Spinner size={12} /> : <Icon name="arrow.up" size={13} />}</button>
      </div>
      {hasFailed && <HubInlineStatus tone="error" message={t("hub.inbox.continue.failed")} />}
    </div>
  );
}

function ReminderButton({ titleKey, arrival, onRemind }: { titleKey: "hub.inbox.action.remind" | "hub.inbox.action.changeTime"; arrival?: number; onRemind: (at: number) => void }): JSX.Element {
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <HubButton title={t(titleKey)} role="secondary" icon="clock.arrow.circlepath" buttonRef={button} onPress={() => setOpen(!isOpen)} />
      {isOpen && <ReminderMenu anchor={button} title={t(titleKey)} {...(arrival === undefined ? {} : { arrival })} onConfirm={onRemind} onClose={() => setOpen(false)} />}
    </>
  );
}

function Buttons({ item, canOpenSource, isBriefing, actions }: { item: InboxItemSummary; canOpenSource: boolean; isBriefing: boolean; actions: ItemDetailActions }): JSX.Element {
  const row = useWrapMark<HTMLDivElement>();
  const [isCopied, setCopied] = useState(false);
  useEffect(() => {
    if (!isCopied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [isCopied]);
  const { done, icon, title } = stateAction(item.state);
  const open = openTitle(item.source.kind);
  const arrival = item.deliverAt === undefined ? {} : { arrival: Date.parse(item.deliverAt) };
  const linkIcon: SymbolName = isCopied ? "checkmark" : "link";
  return (
    <div ref={row} class="hin-buttons">
      {item.state === "scheduled" ? (
        <><HubButton title={t("hub.inbox.action.receiveNow")} role="secondary" icon="tray.and.arrow.down" onPress={actions.receiveNow} /><ReminderButton titleKey="hub.inbox.action.changeTime" {...arrival} onRemind={actions.remind} /></>
      ) : (
        <><HubButton title={title} role={done ? "primary" : "secondary"} icon={icon} onPress={() => actions.setDone(done)} />{done && !isBriefing && <ReminderButton titleKey="hub.inbox.action.remind" onRemind={actions.remind} />}</>
      )}
      <i />
      {/* A meeting that is gone leaves no button; a Pickle that is gone leaves one that does nothing. */}
      {open !== undefined && (item.source.kind !== "meeting" || canOpenSource) && <HubButton title={open} role="secondary" icon="arrow.up.right" isEnabled={canOpenSource} onPress={actions.openSource} />}
      <span />
      {item.state !== "scheduled" && <HubGlyphButton icon={linkIcon} size={14} label={t("hub.inbox.action.copyLink")} onPress={() => { actions.copyLink(); setCopied(true); }} />}
      <HubGlyphButton icon="trash" size={14} label={t("hub.inbox.action.delete")} onPress={actions.remove} />
    </div>
  );
}

export function ItemDetail({ item, topic, content, source, now, recipient, canOpenSource, briefing, draft, isSending, hasFailed, onDraft, actions }: ItemDetailProps): JSX.Element {
  const latest = item.state === "scheduled" ? undefined : latestArrived(topic, item.id);
  const offersRecording = briefing?.isPlanned && item.state !== "done";
  return (
    <article class="hin-detail" aria-label={item.title}>
      <header>
        <div class="hin-title"><h2 class="hb-selectable">{item.title}</h2>{topic.length > 1 && <TopicMenu topic={topic} openId={item.id} now={now} onOpen={actions.openItem} />}</div>
        <div class="hin-meta"><Icon name={sourceIcon(item.source.kind)} size={12} /><span class="hin-meta-source">{source}</span><span>{["", ...metadata(item, now)].join(" \u00b7 ").trim()}</span>{latest && <button type="button" class="hc-link hb-focus" onClick={() => actions.openItem(latest.id)}>{t("hub.inbox.topic.latest")}</button>}</div>
        {offersRecording && <div class="hin-record"><span>{t("hub.inbox.meeting.autoRecord")}</span><HubSwitch label={t("hub.inbox.meeting.autoRecord")} size="mini" isOn={briefing.autoRecord} onChange={actions.setAutoRecord} /></div>}
        {offersRecording && briefing.repeats && <div class="hin-meta"><Icon name="repeat" size={12} /><span>{t("hub.meetings.series.inboxNote")}</span><button type="button" class="hc-link hb-focus" onClick={actions.excludeSeries}>{t("hub.meetings.series.exclude")}</button></div>}
      </header>
      {item.state === "scheduled" && item.deliverAt !== undefined && <p class="hin-arrives"><Icon name="clock" size={13} />{t("hub.inbox.scheduled.banner", scheduledTime(Date.parse(item.deliverAt)))}</p>}
      <div class="hin-body" tabIndex={-1}>
        {content ? (
          <>
            <Reading text={content.body} onOpenLink={actions.openLink} />
            {item.source.kind === "meeting" && !canOpenSource && <p class="hc-hint">{t("hub.inbox.meeting.noNewBriefing")}</p>}
            {content.attachments.length > 0 && <div class="hin-files">{content.attachments.map((file) => <Attachment key={file.path} file={file} onOpen={actions.openAttachment} />)}</div>}
          </>
        ) : <Spinner size={16} label={t("hub.stats.loading")} />}
      </div>
      {item.state !== "scheduled" && <ContinueField recipient={recipient} draft={draft} isSending={isSending} hasFailed={hasFailed} onDraft={onDraft} onSend={actions.send} />}
      <Buttons item={item} canOpenSource={canOpenSource} isBriefing={briefing !== undefined} actions={actions} />
    </article>
  );
}
