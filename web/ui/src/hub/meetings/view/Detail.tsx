/** The right side: the title, which is renamed in place, the facts under it, the tabs and the menu (`PickyHubMeetingDetailView`). */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubTextArea } from "../../components/fields";
import { HubMenu, type HubMenuItem } from "../../components/menu";
import { useMeetings, useSelected, type DetailTab } from "../context";
import { canSummarizeAgain, canTranscribeAgain, headerMeta, TRANSCRIBERS } from "../model/detail";
import { meetingLink } from "../model/format";
import { canContinue, isVirtual, virtualHeaderMeta } from "../model/virtual";
import { transcriberName } from "../../settings/model/meetings";
import { InfoTab } from "./InfoTab";
import { NotesTab } from "./NotesTab";
import { QuietIconButton, useCopied } from "./parts";
import { TranscriptTab } from "./TranscriptTab";

const TAB_KEY: Record<DetailTab, string> = { notes: "hub.meetings.tab.notes", transcript: "hub.meetings.tab.transcript", info: "hub.meetings.tab.info" };
const TABS = ["notes", "transcript", "info"] as const;

/** A press on it takes the focus from a field on the Mac: another field, text that can be selected, and a `PickyHubButton`, which has a native button under it. */
const takesFocus = (target: Element): boolean => target.closest("input, textarea, [contenteditable], .hb-button") !== null || getComputedStyle(target).userSelect === "text";

/**
 * Return or leaving the field saves, Esc does not; an empty title goes back to the old one. A press elsewhere in the page leaves it only
 * where one does on the Mac (`isTitleFieldFocused`): rows, tabs and plain words do not. Another meeting takes the field away with what was
 * typed: `commitTitle` in Swift returns once the renaming is over.
 */
function TitleField({ title, onDone }: { title: string; onDone: (title: string | undefined) => void }): JSX.Element {
  const [text, setText] = useState(title);
  const field = useRef<HTMLTextAreaElement>(null);
  const isDone = useRef(false);
  const finish = (next: string | undefined): void => {
    if (isDone.current) return;
    isDone.current = true;
    onDone(next);
  };
  // With the field, not a frame after it: the next key and the next press are for it already.
  useLayoutEffect(() => {
    const node = field.current!;
    node.focus({ preventScroll: true });
    node.select();
    const onPress = (event: MouseEvent): void => { if (event.target instanceof Element && event.target !== node && !takesFocus(event.target)) event.preventDefault(); };
    document.addEventListener("mousedown", onPress, true);
    return () => {
      // Taken off the page it loses the focus too, which is no leaving.
      isDone.current = true;
      document.removeEventListener("mousedown", onPress, true);
    };
  }, []);
  const onFocusOut = ({ relatedTarget }: FocusEvent): void => {
    // Another window has the keys now, and the field has the focus still. A menu gives it back, or ends the renaming.
    if (document.activeElement === field.current || (relatedTarget instanceof Element && relatedTarget.closest(".hb-menu"))) return;
    finish(field.current!.value);
  };
  const label = t("hub.meetings.event.editor.title.placeholder");
  return <div class="hm-title-field" onFocusOut={onFocusOut}><HubTextArea inputRef={field} label={label} placeholder={label} lines={[1, 5]} insets={4} value={text} onInput={setText} onSubmit={() => finish(field.current!.value)} onCancel={() => finish(undefined)} /></div>;
}

function Title(): JSX.Element {
  const { attempt, actions } = useMeetings();
  const { meeting, isRenaming, setRenaming } = useSelected();
  /** The title just saved, until the Host's answer brings it back as the meeting's. */
  const [saved, setSaved] = useState<string>();
  useEffect(() => setSaved(undefined), [meeting.title]);
  const shown = saved ?? meeting.title;
  const finish = (typed: string | undefined): void => {
    setRenaming(false);
    const title = (typed ?? "").replaceAll("\n", " ").trim();
    if (title === "" || title === shown) return;
    setSaved(title);
    void attempt("rename", () => actions.edit(meeting.id, { title })).then((went) => { if (!went) setSaved(undefined); });
  };
  if (isRenaming) return <TitleField title={shown} onDone={finish} />;
  // The pencil follows the last word, and is on the page only under the pointer: a hidden one could take a line of its own.
  return <h2 class="hm-title"><button type="button" class="hb-focus" aria-description={t("hub.meetings.rename")} onClick={() => setRenaming(true)}>{shown}<Icon name="pencil" size={14} /></button></h2>;
}

function MoreMenu(): JSX.Element | null {
  const { busy, isCompact, attempt, actions } = useMeetings();
  const { meeting, detail, summarizeAgain } = useSelected();
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const items: HubMenuItem[] = [];
  // The narrowest window has no room for a third control beside the tabs.
  if (isCompact && canContinue(meeting)) items.push({ title: t("hub.meetings.virtual.continue"), icon: "bubble.left.and.bubble.right", onSelect: () => void attempt("continueVirtual", () => actions.continueVirtual(meeting.id)) });
  if (canSummarizeAgain(meeting)) items.push({ title: t("hub.meetings.context.resummarize"), icon: "text.badge.checkmark", onSelect: summarizeAgain });
  if (canTranscribeAgain(meeting, detail)) items.push({ title: t("hub.meetings.context.retranscribe"), icon: "waveform", items: TRANSCRIBERS.map((transcriber) => ({ title: transcriberName(transcriber), onSelect: () => void attempt("retranscribe", () => actions.retranscribe(meeting.id, transcriber)) })) });
  if (items.length === 0) return null;
  const label = t("hub.meetings.moreActions");
  return (
    <>
      <QuietIconButton icon="ellipsis" label={label} buttonRef={button} aria-haspopup="menu" aria-expanded={isOpen} isEnabled={!busy.has("retry") && !busy.has("retranscribe") && !busy.has("continueVirtual")} onPress={() => setOpen(!isOpen)} />
      {isOpen && <HubMenu anchor={button} align="end" label={label} items={items} onClose={() => setOpen(false)} />}
    </>
  );
}

export function Detail(): JSX.Element {
  const { busy, isCompact, attempt, actions } = useMeetings();
  const { meeting, tab, setTab } = useSelected();
  const [isCopied, markCopied] = useCopied();
  return (
    <article class="hm-detail" aria-label={meeting.title}>
      <header>
        <Title />
        <p class="hm-meta"><Icon name={isVirtual(meeting) ? "bubble.left.and.bubble.right" : "calendar"} size={10} /><span>{isVirtual(meeting) ? virtualHeaderMeta(meeting) : headerMeta(meeting)}</span></p>
        <div class="hm-tabs">
          <nav>{TABS.map((one) => <button key={one} type="button" class="hm-tab hb-focus" aria-current={one === tab ? "true" : undefined} onClick={() => setTab(one)}>{t(TAB_KEY[one])}</button>)}</nav>
          <span class="hm-tab-actions">
            {!isCompact && canContinue(meeting) && <HubButton title={t("hub.meetings.virtual.continue")} role="secondary" icon="bubble.left.and.bubble.right" isBusy={busy.has("continueVirtual")} onPress={() => void attempt("continueVirtual", () => actions.continueVirtual(meeting.id))} />}
            <QuietIconButton icon={isCopied ? "checkmark" : "link"} label={t("hub.meetings.copyLink")} onPress={() => { actions.copyText(meetingLink(meeting.id)); markCopied(); }} />
            <MoreMenu />
          </span>
        </div>
      </header>
      {tab === "notes" ? <NotesTab /> : tab === "transcript" ? <TranscriptTab /> : <InfoTab />}
    </article>
  );
}
