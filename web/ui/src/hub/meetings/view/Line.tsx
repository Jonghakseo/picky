/** One line of a transcript, and the menu that says who its voice is (`PickyHubMeetingSegmentRow`, `PickyHubMeetingVoiceNameMenu`). */
import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { memo } from "../../../memo";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubTextField } from "../../components/fields";
import { HubMiddleCut } from "../../components/fit";
import { HubPopover } from "../../components/popover";
import { SCROLL_TO_LINE_MS } from "../constants";
import { clock, meetingLink } from "../model/format";
import { isVoiceNamed, speakerLabel } from "../model/transcript";
import type { MeetingAction, MeetingsActions, MeetingSegment, MeetingVoiceName, PlaybackPort } from "../types";
import { Label, Marked, Note, useCopied } from "./parts";

/** Brings a line to the middle. Lines outside the view have an estimated height, so its place is read at every step. */
export function scrollToLine(lines: HTMLElement, index: number): () => void {
  const from = lines.scrollTop;
  const isStill = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let [frame, began] = [0, 0];
  const step = (now: number): void => {
    began ||= now;
    const node = lines.querySelectorAll<HTMLElement>(".hm-line")[index];
    if (!node) return;
    const share = isStill ? 1 : Math.min(1, (now - began) / SCROLL_TO_LINE_MS);
    const place = node.getBoundingClientRect().top - lines.getBoundingClientRect().top + lines.scrollTop + node.offsetHeight / 2 - lines.clientHeight / 2;
    lines.scrollTop = from + (place - from) * (1 - (1 - share) ** 2);
    if (share < 1) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

interface VoiceMenuProps {
  current: MeetingVoiceName | undefined;
  choices: readonly string[];
  rewritesNotes: boolean;
  onPick: (name: string | undefined, isMe: boolean) => void;
}

/** The user, an attendee, or a name typed in. */
function VoiceMenu({ current, choices, rewritesNotes, onPick }: VoiceMenuProps): JSX.Element {
  const own = current?.me ? undefined : current?.name;
  const [typed, setTyped] = useState(own !== undefined && !choices.includes(own) ? own : "");
  const row = (title: string, isCurrent: boolean, onPress: () => void, isQuiet = false): JSX.Element => (
    <button key={title} type="button" class="hm-voice hb-focus" data-quiet={isQuiet || undefined} onClick={onPress}><HubMiddleCut class="hm-name" text={title} />{isCurrent && <Icon name="checkmark" size={11} label={t("hub.meetings.speaker.name.current")} />}</button>
  );
  return (
    <>
      <Label text={t("hub.meetings.speaker.name.title")} />
      {row(t("hub.meetings.speaker.me"), current?.me === true, () => onPick(undefined, true))}
      {choices.map((name) => row(name, own === name, () => onPick(name, false)))}
      <HubTextField label={t("hub.meetings.speaker.name.other")} placeholder={t("hub.meetings.speaker.name.other")} value={typed} onInput={setTyped} onSubmit={() => { if (typed.trim() !== "") onPick(typed.trim(), false); }} />
      {current && <><hr />{row(t("hub.meetings.speaker.name.clear"), false, () => onPick(undefined, false), true)}</>}
      {rewritesNotes && <Note text={t("hub.meetings.speaker.name.note")} />}
    </>
  );
}

function Speaker({ label, isUser, segment, name, ...menu }: { label: string; isUser: boolean; segment: MeetingSegment; name: MeetingVoiceName | undefined } & Omit<VoiceMenuProps, "current" | "onPick"> & { onPick: VoiceMenuProps["onPick"] | undefined }): JSX.Element {
  const button = useRef<HTMLButtonElement>(null);
  const [isOpen, setOpen] = useState(false);
  const { onPick, ...shown } = menu;
  const look = { class: "hm-speaker", "data-user": isUser || undefined, "data-voice": segment.voice !== undefined || undefined };
  if (!onPick) return <span {...look} title={label}>{label}</span>;
  const help = t("hub.meetings.speaker.name.help", label);
  return (
    <>
      <button ref={button} type="button" {...look} class="hm-speaker hb-focus" aria-label={help} title={help} aria-haspopup="dialog" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}><span>{label}</span>{!isVoiceNamed(name) && <Icon name="chevron.down" size={9} />}</button>
      {isOpen && <HubPopover edge="below" anchor={button} label={t("hub.meetings.speaker.name.title")} width={240} class="hm-voices" onClose={() => setOpen(false)}><VoiceMenu {...shown} current={name} onPick={(given, isMe) => { setOpen(false); onPick(given, isMe); }} /></HubPopover>}
    </>
  );
}

export interface LineProps {
  segment: MeetingSegment;
  meetingId: string;
  query: string;
  /** The longest position of the meeting: every time is written like it. */
  longest: number;
  tags: readonly MeetingAction[] | undefined;
  isTarget: boolean;
  voiceName: MeetingVoiceName | undefined;
  choices: readonly string[];
  canName: boolean;
  rewritesNotes: boolean;
  canSeek: boolean;
  playback: PlaybackPort;
  actions: MeetingsActions;
  onName: (voice: number, name: string | undefined, isMe: boolean) => void;
}

/** Drawn again only when something of its own changed: a long meeting has thousands. */
export const Line = memo(function Line({ segment, meetingId, query, longest, tags, isTarget, voiceName, choices, canName, rewritesNotes, canSeek, playback, actions, onName }: LineProps): JSX.Element {
  const [isCopied, markCopied] = useCopied();
  const { startMs, voice, speaker, suspect, text } = segment;
  const label = speakerLabel(segment, voiceName);
  const time = clock(startMs, longest);
  const play = (): void => {
    playback.seek(startMs);
    playback.play();
  };
  return (
    <div class="hm-line" data-tinted={isTarget || tags !== undefined || undefined} data-target={isTarget || undefined} data-suspect={suspect || undefined}>
      {canSeek ? <button type="button" class="hm-line-time hb-focus" title={t("hub.meetings.transcript.playFrom")} aria-label={t("hub.meetings.transcript.playFromTime", time)} onClick={play}>{time}</button> : <span class="hm-line-time">{time}</span>}
      {label && <Speaker label={label} isUser={voice === undefined ? speaker === "me" : voiceName?.me === true} segment={segment} name={voiceName} choices={choices} rewritesNotes={rewritesNotes} onPick={canName && voice !== undefined ? (name, isMe) => onName(voice, name, isMe) : undefined} />}
      <p class="hm-line-text"><span class="hb-selectable"><Marked text={text} query={query} /></span>{suspect && <Icon name="questionmark.circle" size={11} label={t("hub.meetings.transcript.suspect")} />}</p>
      <button type="button" class="hm-line-link hb-focus" data-copied={isCopied || undefined} aria-label={t("hub.meetings.transcript.copyLink")} title={t("hub.meetings.transcript.copyLink")} onClick={() => { actions.copyText(meetingLink(meetingId, startMs)); markCopied(); }}><Icon name={isCopied ? "checkmark" : "link"} size={11} /></button>
      {tags?.map((action) => <p key={action.number} class="hm-line-tag"><Icon name="checklist" size={10} /><span>{t("hub.meetings.transcript.actionTag", action.title)}</span></p>)}
    </div>
  );
});
