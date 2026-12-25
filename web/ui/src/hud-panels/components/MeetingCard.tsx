/**
 * The meeting card the dock's meeting row opens, and the sheet that hands its actions to a Pickle
 * (Picky/HUD/Meetings/PickyMeetingCardView.swift, PickyMeetingActionRowView.swift, PickyMeetingHandoffSheet.swift). It shows one phase
 * at a time. Recording, transcription and the conversation are native; only their state comes here.
 */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "../../icon/Icon";
import { ReadingDocument } from "../../reading/ReadingDocument";
import { t } from "../copy";
import {
  actionLeading, actionReason, actionTime, actionTrailing, briefingPreview, canHandOff, canRemoveAction, checkedAtFirst, composerText, COMPOSER_SENT_MS, conversationBanners, conversationControls, conversationStatus, elapsedText,
  groqShortcut, handoffTitle, healthText, isActionDone, isMicOpen, meetingGlyph, meetingMeta, meetingSteps, newestLines, ownerText, recordingControls,
  type MeetingAction, type MeetingCardModel, type MeetingControl, type MeetingHealth, type MeetingLine, type MeetingPhase, type MeetingStep,
} from "../model/meeting";
import { homeRelative, type PathPlace } from "../model/paths";
import { panelStyle } from "../pending-tokens";
import { classes, hasCommand, isTyping, Menu, MiddleText, Spinner } from "./parts";

export interface MeetingCardActions {
  /** Pause or resume a recording or a conversation. */
  togglePause(): void;
  stop(): void;
  /** The field under the card: a memo while recording, a question afterwards, a typed turn in a conversation. */
  submit(text: string): void;
  openPage(): void;
  startRecording(): void;
  declineRecording(): void;
  setAutoRecord(isOn: boolean): void;
  openBriefing(): void;
  prepareBriefing(): void;
  /** "Don't Wait": transcribe on this computer what Groq has not done. */
  finishHere(): void;
  keepRecording(nextMeetingId: string): void;
  switchRecording(nextMeetingId: string): void;
  continueConversation(): void;
  /** Opens the sheet with everything checked that can go, or with one action only. */
  handOff(only?: number): void;
  setActionDone(number: number, isDone: boolean): void;
  removeAction(number: number): void;
  openPickle(number: number): void;
  openUrl(url: string): void;
}

export interface MeetingCardProps { meeting: MeetingCardModel; place: PathPlace; actions: MeetingCardActions; onClose(): void }

export function MeetingCard({ meeting, place, actions, onClose }: MeetingCardProps): JSX.Element {
  const { phase } = meeting;
  const glyph = meetingGlyph(phase);
  const composer = composerText(phase);
  const hasTimer = phase.kind === "live" || phase.kind === "liveUnavailable" || phase.kind === "conversation";
  const isQuiet = phase.kind === "conversation" && !isMicOpen(phase.floor, phase.mode);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (isTyping(event) || !hasCommand(event) || event.shiftKey || event.key.toLowerCase() !== "w") return;
    event.preventDefault();
    onClose();
  };
  return (
    <section class="pn pn-meeting" style={panelStyle} aria-label={meeting.title} onKeyDown={onKeyDown}>
      <header class="pn-meeting-header">
        <span class="pn-meeting-glyph" data-tone={glyph.tone}><Icon name={glyph.symbol} size={18} /></span>
        <div class="pn-meeting-heading"><h2>{meeting.title}</h2><p>{meetingMeta(meeting)}</p></div>
        {hasTimer ? <span class={classes("pn-meeting-timer", isQuiet && "is-quiet")} role="timer">{elapsedText(meeting.elapsed)}</span> : null}
        {phase.kind === "done" ? <button type="button" class="pn-link is-strong" onClick={actions.openPage}>{t("meeting.card.openPage")}</button> : null}
      </header>
      <PhaseBody meeting={meeting} place={place} actions={actions} />
      {composer ? <Composer key={phase.kind} {...composer} onSubmit={actions.submit} /> : null}
      <button type="button" class="pn-meeting-close" aria-label={t("common.close")} onClick={onClose}><Icon name="xmark" size={10} /></button>
    </section>
  );
}

function PhaseBody({ meeting, place, actions }: Pick<MeetingCardProps, "meeting" | "place" | "actions">): JSX.Element {
  const { phase } = meeting;
  switch (phase.kind) {
    case "upcoming": return <Upcoming phase={phase} actions={actions} />;
    case "detectedCall": return (
      <div class="pn-meeting-body">
        <p class="pn-meeting-note is-body">{t("meeting.card.call.question")}</p>
        <Controls><DeclineButton actions={actions} /><RecordButton actions={actions} /></Controls>
      </div>
    );
    case "live": return (
      <div class="pn-meeting-body">
        <NextMeeting meeting={meeting} actions={actions} />
        <HealthBanner health={phase.health} />
        <h3 class="pn-meeting-caption">{t("meeting.card.live.caption")}</h3>
        <TranscriptLines lines={phase.lines} me={t("meeting.card.speaker.me")} them={t("meeting.card.speaker.them")} />
        {phase.strayCandidates?.length ? <div class="pn-meeting-strays">{phase.strayCandidates.map((title, index) => <Candidate key={index} title={title} />)}</div> : null}
        <ControlButtons controls={recordingControls(phase.isPaused)} actions={actions} />
      </div>
    );
    case "liveUnavailable": return (
      <div class="pn-meeting-body">
        <NextMeeting meeting={meeting} actions={actions} />
        <HealthBanner health={phase.health} />
        <p class="pn-meeting-note">{t("meeting.card.unavailable.note")}</p>
        <ControlButtons controls={recordingControls(phase.isPaused)} actions={actions} />
      </div>
    );
    case "summarizing": case "groqWait": return <Steps phase={phase} actions={actions} />;
    case "done": return <Done phase={phase} place={place} actions={actions} />;
    case "conversation": {
      const status = conversationStatus(phase);
      return (
        <div class="pn-meeting-body">
          {conversationBanners(phase).map((banner) => <Banner key={banner.symbol} {...banner} />)}
          <TranscriptLines lines={phase.lines} me={t("meeting.card.speaker.me")} them={phase.personaName} isCapped />
          <p class={classes("pn-meeting-status", status.isWarning && "is-warning")} role="status"><Icon name={status.symbol} size={12} />{status.text}</p>
          <ControlButtons controls={conversationControls(phase.floor)} actions={actions} />
        </div>
      );
    }
  }
}

/* Buttons ---------------------------------------------------------------------------------------------------------------------- */

function CardButton({ title, symbol, role, isDisabled = false, isBusy = false, onClick }: { title: string; symbol?: SymbolName; role: MeetingControl["role"]; isDisabled?: boolean; isBusy?: boolean; onClick: () => void }): JSX.Element {
  return <button type="button" class="pn-card-button" data-role={role} disabled={isDisabled || isBusy} aria-busy={isBusy || undefined} onClick={onClick}>{isBusy ? <Spinner size={11} /> : symbol ? <Icon name={symbol} size={12} /> : null}{title}</button>;
}

const Controls = ({ children }: { children: ComponentChildren }): JSX.Element => <div class="pn-meeting-controls"><span class="pn-spacer" />{children}</div>;
const ControlButtons = ({ controls, actions }: { controls: readonly MeetingControl[]; actions: MeetingCardActions }): JSX.Element =>
  <Controls>{controls.map(({ action, ...button }) => <CardButton key={action} {...button} onClick={action === "stop" ? actions.stop : actions.togglePause} />)}</Controls>;
const DeclineButton = ({ actions }: { actions: MeetingCardActions }): JSX.Element => <CardButton title={t("meeting.card.decline")} role="secondary" onClick={actions.declineRecording} />;
const RecordButton = ({ actions }: { actions: MeetingCardActions }): JSX.Element => <CardButton title={t("meeting.card.start")} symbol="mic.fill" role="primary" onClick={actions.startRecording} />;

/* Phases ----------------------------------------------------------------------------------------------------------------------- */

function Upcoming({ phase, actions }: { phase: Extract<MeetingPhase, { kind: "upcoming" }>; actions: MeetingCardActions }): JSX.Element {
  const preview = briefingPreview(phase.briefingBody);
  return (
    <div class="pn-meeting-body">
      {phase.briefing === "off" ? null : <h3 class="pn-meeting-caption">{t("meeting.card.upcoming.briefing")}</h3>}
      {phase.briefing === "ready" ? (
        <>
          {preview === undefined ? null : <ReadingDocument preset="compact" text={preview} onOpenLink={actions.openUrl} />}
          <button type="button" class="pn-link is-strong" onClick={actions.openBriefing}>{t("meeting.card.upcoming.openBriefing")}<Icon name="arrow.up.right" size={11} /></button>
        </>
      ) : null}
      {/* Before the record window preparing is the card's main answer; inside it, recording is. */}
      {phase.briefing === "offered" ? <><p class="pn-meeting-note is-body">{t("meeting.card.upcoming.briefing.offer")}</p><CardButton title={t("meeting.dock.briefing.prepare")} symbol="sparkles" role={phase.canRecordNow ? "secondary" : "primary"} onClick={actions.prepareBriefing} /></> : null}
      {phase.briefing === "preparing" ? <p class="pn-meeting-note is-body pn-loading" role="status"><Spinner />{t("meeting.card.upcoming.briefing.preparing")}</p> : null}
      {phase.briefing === "failed" ? <><p class="pn-meeting-note is-caution">{t("meeting.card.upcoming.briefing.failed")}</p><CardButton title={t("meeting.dock.briefing.retry")} symbol="arrow.clockwise" role="secondary" onClick={actions.prepareBriefing} /></> : null}
      <div class="pn-meeting-controls">
        {phase.canRecordNow ? <span class="pn-spacer" /> : (
          <>
            {/* Earlier, a recording would be attached to a meeting that has not begun. */}
            <button type="button" class="pn-switch" role="switch" aria-checked={phase.autoRecord} onClick={() => actions.setAutoRecord(!phase.autoRecord)}>{t("hub.meetings.autoRecord")}<span class="pn-switch-track" /></button>
            <span class="pn-spacer" />
          </>
        )}
        <DeclineButton actions={actions} />
        {phase.canRecordNow ? <RecordButton actions={actions} /> : null}
      </div>
    </div>
  );
}

function NextMeeting({ meeting: { next }, actions }: Pick<MeetingCardProps, "meeting" | "actions">): JSX.Element | null {
  if (!next) return null;
  return (
    <div class="pn-meeting-next" role="group" aria-label={t("meeting.card.handover.title", next.title)}>
      <strong>{t("meeting.card.handover.title", next.title)}</strong>
      <p>{t("meeting.card.handover.detail")}</p>
      <Controls><CardButton title={t("meeting.card.handover.continue")} role="secondary" onClick={() => actions.keepRecording(next.id)} /><CardButton title={t("meeting.card.handover.switch")} role="primary" onClick={() => actions.switchRecording(next.id)} /></Controls>
    </div>
  );
}

const Banner = ({ symbol, text, tone }: { symbol: SymbolName; text: string; tone: "accent" | "caution" | "warning" }): JSX.Element => <p class="pn-meeting-banner" data-tone={tone} role="status"><Icon name={symbol} size={12} /><span>{text}</span></p>;

function HealthBanner({ health }: { health: MeetingHealth }): JSX.Element | null {
  const text = healthText(health);
  return text === undefined ? null : <Banner symbol="exclamationmark.triangle.fill" text={text} tone={health === "silent" ? "warning" : "caution"} />;
}

/** Both labels take part in every row's column, so all lines start at one edge. A persona's long name is cut at 96 points. */
function TranscriptLines({ lines, me, them, isCapped = false }: { lines: readonly MeetingLine[]; me: string; them: string; isCapped?: boolean }): JSX.Element {
  return (
    <div class={classes("pn-lines-of-talk", isCapped && "is-capped")} role="log">
      {newestLines(lines).map((line) => (
        <div key={line.id} class="pn-talk" data-final={line.isFinal || undefined}>
          <span class="pn-speaker" data-speaker={line.speaker}>
            <span aria-hidden="true">{me}</span><span aria-hidden="true">{them}</span>
            <span class="is-shown">{line.speaker === undefined ? "" : line.speaker === "me" ? me : them}</span>
          </span>
          <div class="pn-talk-text"><p class="pn-text">{line.text}</p>{line.candidates?.map((title, index) => <Candidate key={index} title={title} />)}</div>
        </div>
      ))}
    </div>
  );
}

/** Not a button, so it does not wear the accent. */
const Candidate = ({ title }: { title: string }): JSX.Element => <span class="pn-candidate"><Icon name="checklist" size={11} /><span>{t("meeting.card.candidate", title)}</span></span>;

const STEP_SYMBOLS: Readonly<Record<Exclude<MeetingStep["state"], "running">, SymbolName>> = { done: "checkmark.circle.fill", paused: "clock", waiting: "circle" };

function Steps({ phase, actions }: { phase: Extract<MeetingPhase, { kind: "summarizing" | "groqWait" }>; actions: MeetingCardActions }): JSX.Element {
  const shortcut = groqShortcut(phase);
  const [now, setNow] = useState(Date.now);
  // The button appears 30 seconds into the run with nothing else on the card changing: one timer for that moment.
  useEffect(() => {
    if (!shortcut || shortcut.from <= Date.now()) return setNow(Date.now());
    const timer = setTimeout(() => setNow(Date.now()), shortcut.from - Date.now());
    return () => clearTimeout(timer);
  }, [shortcut?.from]);
  return (
    <div class="pn-meeting-body pn-steps">
      <ol>{meetingSteps(phase).map((step) => (
        <li key={step.title} data-state={step.state} aria-current={step.state === "running" ? "step" : undefined}>
          {step.state === "running" ? <Ring /> : <Icon name={STEP_SYMBOLS[step.state]} size={15} />}
          <span>{step.title}</span>{step.detail === undefined ? null : <small>{step.detail}</small>}
        </li>
      ))}</ol>
      <p class="pn-meeting-note">{t("meeting.card.summarizing.note")}</p>
      {shortcut && shortcut.from <= now ? <div class="pn-meeting-row"><small>{shortcut.detail}</small><CardButton title={shortcut.title} role="secondary" onClick={actions.finishHere} /></div> : null}
    </div>
  );
}

/** Work goes on, without a spinner that never stops. */
const Ring = ({ isFaint = false }: { isFaint?: boolean }): JSX.Element => (
  <svg class={classes("pn-ring", isFaint && "is-faint")} viewBox="0 0 14 14" width="14" height="14" aria-hidden="true"><circle cx="7" cy="7" r="6" /><circle cx="7" cy="7" r="6" pathLength="100" stroke-dasharray="62 100" transform="rotate(-90 7 7)" /></svg>
);

function Done({ phase, place, actions }: { phase: Extract<MeetingPhase, { kind: "done" }>; place: PathPlace; actions: MeetingCardActions }): JSX.Element {
  const { conversation } = phase;
  const feedback = conversation?.feedback?.trim();
  return (
    <>
      <div class="pn-meeting-scroll" tabIndex={0}>
        {conversation?.hasNotes === false ? <p class="pn-meeting-note is-quiet">{t("meeting.virtual.card.noNotes")}</p> : <ReadingDocument preset="compact" text={phase.summary} onOpenLink={actions.openUrl} />}
        {feedback ? <><h3 class="pn-meeting-section">{t("meeting.virtual.card.feedback")}</h3><ReadingDocument preset="compact" text={feedback} onOpenLink={actions.openUrl} /></> : null}
        {phase.actions.length === 0 ? null : (
          <>
            <div class="pn-meeting-row is-list-head">
              <h3 class="pn-meeting-section">{t("meeting.card.actions.title", phase.actions.length)}</h3>
              {phase.actions.some(canHandOff) ? <CardButton title={t("meeting.card.process")} symbol="arrow.turn.up.right" role="primary" onClick={() => actions.handOff()} /> : null}
            </div>
            <MeetingActionList items={phase.actions} place={place} actions={actions} />
          </>
        )}
      </div>
      {conversation ? (
        <div class="pn-meeting-row is-footer">
          <small>{conversation.hasNotes ? t("meeting.virtual.card.continue.note") : t("meeting.virtual.card.continue.note.first")}</small>
          <CardButton title={t("meeting.virtual.resume")} symbol="bubble.left.and.bubble.right" role="secondary" isBusy={conversation.isContinuing} onClick={actions.continueConversation} />
        </div>
      ) : null}
    </>
  );
}

/* Actions ---------------------------------------------------------------------------------------------------------------------- */

export interface MeetingActionListProps {
  items: readonly MeetingAction[];
  place: PathPlace;
  /** `hub` presses dim instead of lighting up under the pointer, and its page sets the colors. */
  look?: "hud" | "hub";
  /** A narrow pane puts the status under the quote. */
  isStacked?: boolean;
  actions: Pick<MeetingCardActions, "setActionDone" | "removeAction" | "openPickle" | "handOff">;
}

export const MeetingActionList = ({ items, look = "hud", ...rest }: MeetingActionListProps): JSX.Element => <ul class="pn pn-actions" style={panelStyle} data-look={look}>{items.map((item) => <ActionRow key={item.number} item={item} {...rest} />)}</ul>;

function ActionRow({ item, place, isStacked = false, actions }: Omit<MeetingActionListProps, "items" | "look"> & { item: MeetingAction }): JSX.Element {
  const [menu, setMenu] = useState<{ x: number; y: number } | undefined>(undefined);
  const canRemove = canRemoveAction(item);
  const isDone = isActionDone(item);
  const time = actionTime(item);
  const reason = actionReason(item, place);
  const leading = actionLeading(item);
  const trailing = <ActionStatus item={item} actions={actions} />;
  const remove = (): void => actions.removeAction(item.number);
  return (
    <li class="pn-action" data-done={isDone || undefined} onContextMenu={(event) => { if (!canRemove) return; event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY }); }}>
      <span class="pn-action-lead">
        {leading === "open" || leading === "done" ? <button type="button" aria-label={isDone ? t("meeting.action.markOpen") : t("meeting.action.markDone")} onClick={() => actions.setActionDone(item.number, !isDone)}><Icon name={isDone ? "checkmark.circle.fill" : "circle"} size={15} /></button>
          : leading === "attention" ? <Icon name="exclamationmark.circle" size={15} class="is-attention" /> : <Ring isFaint={leading === "creating"} />}
      </span>
      <div class="pn-action-text">
        <p class="pn-action-title">{item.title}</p>
        {time !== undefined || item.quote ? <p class="pn-action-quote">{time === undefined ? null : <span>{time}</span>}{item.quote ? <q>{item.quote}</q> : null}</p> : null}
        {reason ? <p class={classes("pn-action-reason", reason.isWarning && "is-warning")} title={reason.detail}>{reason.text}</p> : null}
        {isStacked ? trailing : null}
      </div>
      {isStacked ? null : trailing}
      {/* Its room is always kept, so a row does not move when the pointer comes in. */}
      <button type="button" class="pn-action-remove" disabled={!canRemove} title={t("meeting.action.remove")} aria-label={t("meeting.action.remove")} onClick={remove}><Icon name="xmark" size={11} /></button>
      {menu ? <Menu at={menu} items={[{ title: t("meeting.action.remove"), perform: remove }]} onClose={() => setMenu(undefined)} /> : null}
    </li>
  );
}

function ActionStatus({ item, actions }: { item: MeetingAction; actions: MeetingActionListProps["actions"] }): JSX.Element | null {
  const status = actionTrailing(item);
  switch (status.kind) {
    case "none": return null;
    case "tag": return <span class="pn-action-tag">{status.isPerson ? <Icon name="person" size={11} /> : null}{status.text}</span>;
    case "pickle": return <button type="button" class="pn-action-chip" data-finished={status.isFinished || undefined} disabled={!status.canOpen} title={status.pickleTitle} onClick={() => actions.openPickle(item.number)}><Icon name="arrow.up.right" size={11} />{status.text}</button>;
    case "retry": return <button type="button" class="pn-action-chip" onClick={() => actions.handOff(item.number)}><Icon name="arrow.clockwise" size={11} />{status.text}</button>;
  }
}

/* The field -------------------------------------------------------------------------------------------------------------------- */

/** It owns its draft, so typing draws nothing else. After a send it says for a moment that the words went somewhere. */
function Composer({ placeholder, sent, onSubmit }: { placeholder: string; sent?: string; onSubmit: (text: string) => void }): JSX.Element {
  const [draft, setDraft] = useState("");
  const [showsSent, setShowsSent] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const text = draft.trim();
  const send = (): void => {
    if (text === "") return;
    setDraft("");
    onSubmit(text);
    if (sent === undefined) return;
    setShowsSent(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setShowsSent(false), COMPOSER_SENT_MS);
  };
  return (
    <div class="pn-meeting-composer">
      <div>
        <input type="text" value={draft} placeholder={showsSent ? sent : placeholder} aria-label={placeholder} onInput={(event) => { setDraft(event.currentTarget.value); setShowsSent(false); }} onKeyDown={(event) => { if (event.key === "Enter" && !isTyping(event)) { event.preventDefault(); send(); } }} />
        <button type="button" disabled={text === ""} aria-label={t("meeting.card.composer.send")} onClick={send}><Icon name="arrow.up" size={12} /></button>
      </div>
    </div>
  );
}

/* Handing off ------------------------------------------------------------------------------------------------------------------ */

export interface HandoffSheetProps {
  actions: readonly MeetingAction[];
  /** "Hand off again": only this one starts checked. */
  only?: number | undefined;
  /** The folder the Pickle works in; undefined lets the Host use its own. */
  folder: string | undefined;
  place: PathPlace;
  /** Opens the dock's folder list at the field. Its choice comes back as `folder`. */
  onPickFolder(field: HTMLElement): void;
  onConfirm(numbers: number[], folder: string | undefined): void;
  onCancel(): void;
}

export function HandoffSheet({ actions, only, folder, place, onPickFolder, onConfirm, onCancel }: HandoffSheetProps): JSX.Element {
  const items = actions.filter(canHandOff);
  const [checked, setChecked] = useState<ReadonlySet<number>>(() => checkedAtFirst(actions, only));
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => root.current!.focus(), []);
  // Only what is listed counts: an action may have left meanwhile.
  const numbers = items.map((item) => item.number).filter((number) => checked.has(number)).sort((a, b) => a - b);
  const toggle = (number: number): void => setChecked((held) => { const next = new Set(held); if (!next.delete(number)) next.add(number); return next; });
  const folderName = folder === undefined ? t("meeting.handoff.folder.default") : homeRelative(folder, place);
  return (
    <div ref={root} class="pn pn-handoff" style={panelStyle} role="dialog" aria-label={t("meeting.handoff.title")} tabIndex={-1} onKeyDown={(event) => { if (event.key !== "Escape" || isTyping(event)) return; event.preventDefault(); event.stopPropagation(); onCancel(); }}>
      <h2 data-window-drag>{t("meeting.handoff.title")}</h2>
      <ul>{items.map((item) => {
        const isChecked = checked.has(item.number);
        const owner = ownerText(item.owner);
        return (
          <li key={item.number}><button type="button" role="checkbox" aria-checked={isChecked} aria-label={isChecked ? t("meeting.action.deselect", item.title) : t("meeting.action.select", item.title)} onClick={() => toggle(item.number)}>
            <Icon name={isChecked ? "checkmark.square.fill" : "square"} size={15} /><span class="pn-handoff-title">{item.title}</span>
            {owner === undefined ? null : <span class="pn-action-tag"><Icon name="person" size={11} />{owner}</span>}
          </button></li>
        );
      })}</ul>
      <div class="pn-handoff-folder">
        <span>{t("meeting.handoff.folder")}</span>
        <button type="button" aria-haspopup="dialog" aria-label={`${t("meeting.handoff.folder")}: ${folderName}`} onClick={(event) => onPickFolder(event.currentTarget)}><Icon name="folder" size={13} /><MiddleText text={folderName} /><Icon name="chevron.up.chevron.down" size={11} /></button>
      </div>
      <p class="pn-handoff-notes">{t("meeting.handoff.context")}<br />{t("meeting.handoff.draftNote")}</p>
      <Controls><CardButton title={t("common.cancel")} role="secondary" onClick={onCancel} /><CardButton title={handoffTitle(numbers.length)} role="primary" isDisabled={numbers.length === 0} onClick={() => onConfirm(numbers, folder)} /></Controls>
    </div>
  );
}
