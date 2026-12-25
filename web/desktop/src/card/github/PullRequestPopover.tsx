/**
 * The popover of the pull request chip (Picky/HUD/Conversation/GitHub/PickyGithubPullRequestPopoverView.swift): what the merge waits on
 * with the button that moves it on, what is new, then reviews, conversations and CI as one-line rows, and auto-management.
 */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon, type SymbolName } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import { Menu, type MenuItem } from "../../hud/Popups";
import type { Anchor } from "../../dock/model";
import type { PullRequest } from "./pull-request";
import {
  actionFailure, allowsLink, checkedText, checklistOf, clamped, confirmTitle, displayState, eventOf, finishedNote, handOffFailureOf, mergeButtonOf, methodLabel, offersHandOff, STATE_COLOR, stateWord, statusLineOf, styleChoices, workingText,
  type Checklist, type ChecklistRow, type EventBox, type Failure, type MergeMethod, type StyleChoice, type Summary,
} from "./presentation";

/** `PickyGithubResponseStyleLimits`, in UTF-16 units as on the Mac. The Host counts code points, so it takes whatever fits here. */
const INSTRUCTION_MAX = 2_000;
const NOTE_MAX = 500;
/** A note is saved once typing stops this long. */
const NOTE_PAUSE_MS = 700;

export interface PullRequestPopoverProps {
  pull: PullRequest;
  now: number;
  locale: string;
  openUrl(url: string): void;
  showConversation(): void;
  /** Hub > Integrations, with this style's editor when one is named. */
  openIntegrations(styleId?: string): void;
  unlink(): void;
}

/** A merge keeps the commit that was on screen when the question opened: that one is shown, and that one is sent. */
type Question = { kind: "merge" | "enableAutoMerge"; method: MergeMethod; headSha: string } | { kind: "rebase" };

export function PullRequestPopover({ pull, now, locale, openUrl, showConversation, openIntegrations, unlink }: PullRequestPopoverProps): JSX.Element {
  const { summary } = pull;
  const inputs = { ...pull.inputs, now, locale };
  const [asked, setAsked] = useState<Question | undefined>(undefined);
  const [method, setMethod] = useState<MergeMethod | undefined>(undefined);
  const { action } = inputs;
  useEffect(() => { if (action.kind === "working") setAsked(undefined); }, [action.kind]);

  const isReadable = !summary.unreadable;
  const isOpen = summary.state === "open" && isReadable;
  const event = eventOf(summary, inputs);
  const button = isOpen ? mergeButtonOf(summary, action, event) : ({ kind: "none" } as const);
  // The merge state can become another one under the question; then there is nothing left to answer.
  const question = asked && (asked.kind === "rebase" ? button.kind === "updateBranch" : button.kind === asked.kind) ? asked : undefined;
  const link = (url: string, kind?: "ciJob"): void => { if (allowsLink(url, kind)) openUrl(url); };
  const strandedHandOff = !event && isReadable ? handOffFailureOf(inputs.handOffFailure) : undefined;
  const line = isOpen ? statusLineOf(summary) : undefined;
  const failure = isOpen ? actionFailure(action) : undefined;
  const working = isOpen && action.kind === "working" ? workingText(action.action) : undefined;

  const chosen = (methods: { selected: MergeMethod; allowed: MergeMethod[] }): MergeMethod => (method && methods.allowed.includes(method) ? method : methods.selected);
  const statusButton = (): JSX.Element | null => {
    switch (button.kind) {
      case "none": return null;
      case "disableAutoMerge": return <button type="button" class="gh-pill" title={t("hud.github.pr.autoMerge.caption")} onClick={() => pull.run("disableAutoMerge")}>{t("hud.github.pr.autoMerge.disable")}</button>;
      case "updateBranch":
        return <SplitButton title={t("hud.github.pr.update")} isPrimary={button.isPrimary} menuLabel={t("hud.github.pr.update.methodMenu")} onClick={() => pull.run("updateBranch", { rebase: false })} items={[{ label: t("hud.github.pr.update.rebase"), onSelect: () => setAsked({ kind: "rebase" }) }]} />;
      default: {
        const picked = chosen(button.methods);
        const { kind } = button;
        return (
          <SplitButton
            title={kind === "merge" ? methodLabel(picked) : t("hud.github.pr.autoMerge.enable")} isPrimary={button.isPrimary} menuLabel={t("hud.github.pr.merge.methodMenu")} {...(kind === "merge" ? {} : { help: t("hud.github.pr.autoMerge.caption") })}
            onClick={() => setAsked({ kind, method: picked, headSha: summary.headSha })}
            items={button.methods.allowed.length < 2 ? [] : button.methods.allowed.map((allowed) => ({ label: methodLabel(allowed), onSelect: () => setMethod(allowed), ...(kind === "merge" ? {} : { checked: allowed === picked }) }))}
          />
        );
      }
    }
  };

  return (
    <div class="gh-popover">
      <div class="gh-fixed">
        <Header summary={summary} />
        {isReadable ? null : <Line symbol="eye.slash" color="var(--ds-color-warning-text)"><p class="gh-text">{t("hud.github.pr.unreadable.notice")}</p></Line>}
        {action.kind === "notice" ? <Line symbol="info.circle" color="var(--ds-color-info)"><p class="gh-strong">{t("hud.github.pr.notice.branchKept")}</p><p class="gh-text is-selectable">{action.message}</p></Line> : null}
        {strandedHandOff ? <FailureBox failure={strandedHandOff} isBoxed /> : null}
        {line || failure || working || question ? (
          <div class="gh-stack">
            {line ? (
              <div class="gh-status" style={{ "--gh-tone": line.color }}>
                <Line symbol={line.symbol} color={line.color}><p class="gh-label">{line.text}</p>{line.detail ? <p class="gh-text">{line.detail}</p> : null}</Line>
                {question || working || button.kind === "none" ? null : <div class="gh-status-button">{statusButton()}</div>}
              </div>
            ) : null}
            {failure ? <FailureBox failure={failure} isBoxed /> : null}
            {working ? <p class="gh-text gh-working"><Spinner />{working}</p> : null}
            {question ? <QuestionBox key={question.kind} question={question} summary={summary} onCancel={() => setAsked(undefined)} onConfirm={(deleteBranch) => {
              if (question.kind === "rebase") pull.run("updateBranch", { rebase: true });
              else pull.run(question.kind, { method: question.method, headSha: question.headSha, ...(question.kind === "merge" ? { deleteBranch } : {}) });
            }} /> : null}
          </div>
        ) : null}
        {/* One blue button at a time: while a question is open, what is new steps aside. */}
        {event && !question ? <EventView event={event} summary={summary} styles={styleChoices(summary, inputs.styles)} pull={pull} showConversation={showConversation} /> : null}
      </div>
      {isReadable && (isOpen || !question) ? (
        <div class="gh-scroll">
          {isOpen ? <ChecklistView checklist={checklistOf(summary, inputs)} openPullRequest={() => link(summary.url)} link={link} onAskAgain={(login) => pull.run("addReviewer", { login })} /> : null}
          {question ? null : <AutoManagement summary={summary} pull={pull} locale={locale} openIntegrations={openIntegrations} />}
        </div>
      ) : null}
      <footer class="gh-footer">
        <TextButton symbol="arrow.up.right" onClick={() => { if (!allowsLink(summary.url)) return; pull.lookedOnGitHub(); openUrl(summary.url); }}>{t("hud.github.pr.footer.openOnGitHub")}</TextButton>
        <span class="gh-checked">{checkedText(summary, now, locale)}</span>
        <MenuButton class="gh-more" label={t("hud.github.pr.footer.more")} items={[{ label: t("hud.github.pr.footer.unlink"), onSelect: unlink }]}><Icon name="ellipsis" size={12} /></MenuButton>
      </footer>
    </div>
  );
}

/* Parts ----------------------------------------------------------------------------------------------------------------------- */

const Spinner = (): JSX.Element => <span class="gh-spinner" aria-hidden="true" />;

const Line = ({ symbol, color, children }: { symbol: SymbolName; color: string; children: ComponentChildren }): JSX.Element => (
  <div class="gh-line"><span class="gh-line-icon" style={{ color }} aria-hidden="true"><Icon name={symbol} size={12} /></span><div class="gh-line-text">{children}</div></div>
);

const FailureBox = ({ failure, isBoxed = false }: { failure: Failure; isBoxed?: boolean }): JSX.Element => (
  <div class={isBoxed ? "gh-failure is-boxed" : "gh-failure"} role="alert"><Line symbol="exclamationmark.triangle.fill" color="var(--ds-color-destructive-text)"><p class="gh-strong">{failure.title}</p><p class="gh-text is-selectable">{failure.detail}</p></Line></div>
);

const TextButton = ({ symbol, onClick, children, ...rest }: { symbol?: SymbolName; onClick: () => void; children: ComponentChildren; title?: string; "aria-label"?: string }): JSX.Element => (
  <button type="button" class="gh-link" onClick={onClick} {...rest}>{children}{symbol ? <Icon name={symbol} size={10.5} /> : null}</button>
);

function MenuButton({ items, label, class: className, children }: { items: MenuItem[]; label: string; class: string; children: ComponentChildren }): JSX.Element {
  const [at, setAt] = useState<Anchor | undefined>(undefined);
  return (
    <>
      <button type="button" class={className} title={label} aria-label={label} aria-haspopup="menu" aria-expanded={at !== undefined} onClick={(event) => setAt(at ? undefined : event.currentTarget.getBoundingClientRect())}>{children}</button>
      {at ? <Menu items={items} at={at} side="top" label={label} onClose={() => setAt(undefined)} /> : null}
    </>
  );
}

function SplitButton({ title, isPrimary, help, menuLabel, items, onClick }: { title: string; isPrimary: boolean; help?: string; menuLabel: string; items: MenuItem[]; onClick: () => void }): JSX.Element {
  return (
    <span class={`gh-split${isPrimary ? " is-primary" : ""}`} title={help}>
      <button type="button" class="gh-split-main" onClick={onClick}>{title}</button>
      {items.length > 0 ? <MenuButton class="gh-split-menu" label={menuLabel} items={items}><Icon name="chevron.down" size={10.5} /></MenuButton> : null}
    </span>
  );
}

function Header({ summary }: { summary: Summary }): JSX.Element {
  const state = displayState(summary);
  return (
    <header class="gh-header" style={{ "--gh-state": STATE_COLOR[state] }}>
      <p class="gh-title"><span class="gh-number">#{summary.number}</span><span class="gh-name" title={summary.title}>{summary.title}</span></p>
      <p class="gh-branch">{state === "open" ? null : <span class="gh-state">{stateWord(state)}</span>}<MiddleCut text={`${summary.repo} \u00b7 ${summary.headRef} \u2192 ${summary.baseRef}`} /></p>
    </header>
  );
}

/** Cut in the middle so that both branches' ends stay readable. */
function MiddleCut({ text }: { text: string }): JSX.Element {
  const half = Math.ceil(text.length / 2);
  return <span class="gh-middle" title={text}><span>{text.slice(0, half)}</span><span><bdi>{text.slice(half)}</bdi></span></span>;
}

/** Return confirms and Esc leaves, wherever in the box the keyboard is; Esc then does not close the popover. */
function useAnswerKeys(onCancel: () => void) {
  const node = useRef<HTMLDivElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useLayoutEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel.current();
    };
    // Before the popover's own listener, which is on the document.
    window.addEventListener("keydown", escape, true);
    node.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => window.removeEventListener("keydown", escape, true);
  }, []);
  return node;
}

function QuestionBox({ question, summary, onConfirm, onCancel }: { question: Question; summary: Summary; onConfirm: (deleteBranch: boolean) => void; onCancel: () => void }): JSX.Element {
  const [deletes, setDeletes] = useState(summary.repository.deleteBranchOnMerge);
  const node = useAnswerKeys(onCancel);
  const isStale = question.kind !== "rebase" && question.headSha !== summary.headSha;
  const sha = question.kind === "rebase" ? "" : question.headSha.slice(0, 7);
  const [title, ...lines] = isStale ? [t("hud.github.pr.merge.confirm.newCommits.title"), t("hud.github.pr.merge.confirm.newCommits.body")]
    : question.kind === "rebase" ? [t("hud.github.pr.update.rebase.confirm.title"), t("hud.github.pr.update.rebase.confirm.body")]
      : question.kind === "merge" ? [`#${summary.number} \u00b7 ${confirmTitle(question.method, summary.baseRef)}`, t("hud.github.pr.merge.confirm.commit", sha)]
        : [t("hud.github.pr.autoMerge.confirm.title"), t("hud.github.pr.autoMerge.confirm.method", methodLabel(question.method)), t("hud.github.pr.autoMerge.confirm.commit", sha), t("hud.github.pr.autoMerge.caption")];
  const confirm = question.kind === "rebase" ? t("hud.github.pr.update.rebase") : question.kind === "merge" ? methodLabel(question.method) : t("hud.github.pr.autoMerge.enable");
  return (
    <div ref={node} class="gh-box gh-question" role="group" aria-label={title}>
      <p class="gh-strong">{title}</p>
      {lines.map((text) => <p key={text} class="gh-text">{text}</p>)}
      {question.kind === "merge" && !isStale ? <label class="gh-check"><input type="checkbox" checked={deletes} onChange={(event) => setDeletes(event.currentTarget.checked)} />{t("hud.github.pr.merge.deleteBranch")}</label> : null}
      <div class="gh-buttons">
        <button type="button" class="gh-pill" {...(isStale ? { "data-autofocus": "" } : {})} onClick={onCancel}>{isStale ? t("common.close") : t("common.cancel")}</button>
        {isStale ? null : <button type="button" class="gh-pill is-primary" data-autofocus onClick={() => onConfirm(deletes)}>{confirm}</button>}
      </div>
    </div>
  );
}

/* What is new ----------------------------------------------------------------------------------------------------------------- */

function EventView({ event, summary, styles, pull, showConversation }: { event: EventBox; summary: Summary; styles: StyleChoice[]; pull: PullRequest; showConversation: () => void }): JSX.Element {
  const [isComposing, setComposing] = useState(false);
  const chosen = styles.find(({ isChosen }) => isChosen)!;
  const items: MenuItem[] = [...styles.map(({ id, menuTitle, isChosen }) => ({ label: menuTitle, checked: isChosen, onSelect: () => pull.handOff({ styleId: id }) })), "separator", { label: t("hud.github.pr.event.handOff.compose"), onSelect: () => setComposing(true) }];
  const handOff = <SplitButton title={t("hud.github.pr.event.handOff")} isPrimary menuLabel={t("hud.github.pr.event.handOff.menu")} onClick={() => pull.handOff()} items={items} />;
  // The button sends the pull request's style: this says which, so nothing goes out that nobody saw.
  const caption = <p class="gh-text">{t("hud.github.pr.event.handOff.caption", chosen.name)}</p>;
  const compose = <ComposeBox initial={chosen.instruction} hasNote={!!summary.note} onCancel={() => setComposing(false)} onSend={(instruction) => { setComposing(false); pull.handOff({ instruction }); }} />;
  const isFolded = event.mode === "collapsed";
  return (
    <section class="gh-event" data-mode={event.mode}>
      {isFolded ? <div class="gh-event-folded"><span class="gh-dot" /><p class="gh-event-line" title={event.title}>{event.title}</p>{isComposing ? null : handOff}</div>
        : <div class="gh-event-head"><span class="gh-dot" /><div><p class="gh-strong">{event.title}</p><p class="gh-text">{event.detail}</p></div></div>}
      {offersHandOff(event) ? (isComposing ? compose : <>{caption}{isFolded ? null : <div class="gh-buttons"><button type="button" class="gh-pill" onClick={() => pull.later()}>{t("hud.github.pr.event.later")}</button>{handOff}</div>}</>) : null}
      {event.mode === "queued" ? <p class="gh-text">{t("hud.github.pr.event.queued")}</p> : null}
      {event.working ? <div class="gh-event-working"><Spinner /><p class="gh-text">{event.working}</p><TextButton onClick={showConversation}>{t("hud.github.pr.event.viewConversation")}</TextButton></div> : null}
      {event.failure ? <FailureBox failure={event.failure} /> : null}
    </section>
  );
}

function ComposeBox({ initial, hasNote, onSend, onCancel }: { initial: string; hasNote: boolean; onSend: (text: string) => void; onCancel: () => void }): JSX.Element {
  const [text, setText] = useState(initial);
  const node = useAnswerKeys(onCancel);
  const words = text.trim();
  const isTooLong = words.length > INSTRUCTION_MAX;
  const canSend = words.length > 0 && !isTooLong;
  return (
    <div ref={node} class="gh-compose">
      <p class="gh-meta">{t("hud.github.pr.event.compose.title")}</p>
      <textarea class={isTooLong ? "is-invalid" : ""} data-autofocus value={text} aria-label={t("hud.github.pr.event.compose.title")} aria-invalid={isTooLong} onInput={(event) => setText(event.currentTarget.value)} />
      <p class={isTooLong ? "gh-text is-error" : "gh-text"}>{isTooLong ? t("hud.github.pr.event.compose.tooLong") : hasNote ? t("hud.github.pr.event.compose.caption.noNote") : t("hud.github.pr.event.compose.caption")}</p>
      <div class="gh-buttons">
        <button type="button" class="gh-pill" onClick={onCancel}>{t("common.cancel")}</button>
        <button type="button" class="gh-pill is-primary" disabled={!canSend} onClick={() => onSend(words)}>{t("hud.github.pr.event.compose.send")}</button>
      </div>
    </div>
  );
}

/* Reviews, conversations, CI --------------------------------------------------------------------------------------------------- */

function ChecklistView({ checklist, openPullRequest, link, onAskAgain }: { checklist: Checklist; openPullRequest: () => void; link: (url: string, kind?: "ciJob") => void; onAskAgain: (login: string) => void }): JSX.Element {
  const [toggled, setToggled] = useState<ReadonlySet<ChecklistRow>>(new Set());
  const { reviews, threads, ci, opensAtFirst } = checklist;
  const row = (name: ChecklistRow, { title, symbol, color, trailing, short, trailingColor }: { title: string; symbol: SymbolName; color: string; trailing?: string | undefined; short?: string; trailingColor: string }, detail: ComponentChildren): JSX.Element => {
    // What was opened or closed by hand is held against what opens by itself.
    const isOpen = opensAtFirst.has(name) !== toggled.has(name);
    const toggle = (): void => setToggled((held) => { const next = new Set(held); if (!next.delete(name)) next.add(name); return next; });
    return (
      <div class="gh-row" data-row-name={name}>
        <button type="button" class="gh-row-head" aria-expanded={isOpen} aria-label={[title, trailing].filter(Boolean).join(", ")} onClick={toggle}>
          <span class="gh-line-icon" style={{ color }}><Icon name={symbol} size={12} /></span><span class="gh-row-title">{title}</span>
          <Fitting texts={[trailing, short].filter((text) => text !== undefined)} color={trailingColor} />
          <span class="gh-chevron"><Icon name={isOpen ? "chevron.down" : "chevron.right"} size={10} /></span>
        </button>
        {isOpen ? <div class="gh-row-detail">{detail}</div> : null}
      </div>
    );
  };
  return (
    <div class="gh-box gh-checklist">
      {row("reviews", { title: t("hud.github.pr.section.reviews"), ...reviews }, reviews.rows.length === 0 ? <p class="gh-text">{t("hud.github.pr.reviews.none")}</p> : reviews.rows.map((reviewer) => (
        <div key={reviewer.login} class="gh-reviewer">
          <span class="gh-line-icon" style={{ color: reviewer.color }}><Icon name={reviewer.symbol} size={12} /></span>
          <div>
            <p class="gh-reviewer-line"><span class="gh-login">@{reviewer.login}</span>{reviewer.isSending ? <Spinner /> : <span class="gh-verdict" style={{ color: reviewer.color }}>{reviewer.status}</span>}</p>
            {reviewer.hasNewCommits || reviewer.canAskAgain ? (
              <p class="gh-reviewer-line">{reviewer.hasNewCommits ? <span class="gh-note">{t("hud.github.pr.reviews.newCommits")}</span> : <span />}{reviewer.canAskAgain ? <button type="button" class="gh-compact" onClick={() => onAskAgain(reviewer.login)}><Icon name="arrow.clockwise" size={10.5} />{t("hud.github.pr.reviews.requestAgain")}</button> : null}</p>
            ) : null}
          </div>
        </div>
      )))}
      {threads ? row("threads", { title: t("hud.github.pr.section.threads"), symbol: "text.bubble", color: "var(--ds-color-text-secondary)", trailingColor: "var(--ds-color-text-secondary)", ...threads }, (
        <>
          {threads.rows.map((thread, index) => (
            <button key={index} type="button" class="gh-thread" onClick={() => (thread.url ? link(thread.url) : openPullRequest())}>
              <span class="gh-line-icon is-quiet"><Icon name="text.bubble" size={10.5} /></span>
              <span class="gh-thread-text">
                <span class="gh-thread-where">{thread.location ? <span class="gh-location"><bdi dir="ltr">{thread.location}</bdi></span> : null}{thread.isOutdated ? <span class="gh-outdated">{t("hud.github.pr.threads.outdated")}</span> : null}</span>
                <span class="gh-thread-words">{thread.words}</span>
              </span>
              {thread.replies ? <span class="gh-note">{thread.replies}</span> : null}
            </button>
          ))}
          <Placeholders count={threads.placeholders} lines={2} />
          {threads.more > 0 ? <TextButton symbol="arrow.up.right" onClick={openPullRequest}>{t("hud.github.pr.threads.more", threads.more)}</TextButton> : null}
        </>
      )) : null}
      {ci ? row("ci", { title: t("hud.github.pr.section.ci"), ...ci, trailingColor: ci.color }, (
        <>
          {ci.jobs.map((job, index) => {
            const inside = <><span class="gh-line-icon" style={{ color: job.isFailing ? "var(--ds-color-destructive-text)" : "var(--ds-color-info)" }}><Icon name={job.isFailing ? "xmark" : "circle.dotted"} size={10.5} /></span><span class="gh-job-name" title={job.name}>{job.name}</span></>;
            return job.url ? <button key={index} type="button" class="gh-job" aria-label={job.label} aria-description={job.hint} onClick={() => link(job.url!, "ciJob")}>{inside}<span class="gh-job-arrow"><Icon name="arrow.up.right" size={10.5} /></span></button>
              : <div key={index} class="gh-job" role="img" aria-label={job.label}>{inside}</div>;
          })}
          <Placeholders count={ci.placeholders} lines={1} />
          {ci.passed ? <div class="gh-job"><span class="gh-line-icon" style={{ color: "var(--ds-color-success-text)" }}><Icon name="checkmark" size={10.5} /></span><span class="gh-job-name">{ci.passed}</span></div> : null}
        </>
      )) : null}
    </div>
  );
}

/** The first text that fits on what is left of the row; the last one is cut. */
function Fitting({ texts, color }: { texts: string[]; color: string }): JSX.Element {
  const node = useRef<HTMLSpanElement>(null);
  const [index, setIndex] = useState(0);
  const key = texts.join("\n");
  useLayoutEffect(() => setIndex(0), [key]);
  useLayoutEffect(() => { if (node.current && index < texts.length - 1 && node.current.scrollWidth > node.current.clientWidth) setIndex(index + 1); });
  return <span ref={node} class="gh-row-trailing" style={{ color }}>{texts[index] ?? texts[0]}</span>;
}

/** Bars where the rows will be, so that the box does not jump when they come. */
const Placeholders = ({ count, lines }: { count: number; lines: 1 | 2 }): JSX.Element | null => (count === 0 ? null : (
  <div class="gh-placeholders" role="status" aria-label={t("hud.github.pr.checklist.loading")}>{Array.from({ length: count }, (_, index) => <div key={index}><i /><span><b style={{ width: index % 2 === 0 ? "150px" : "120px" }} />{lines === 2 ? <b style={{ width: index % 2 === 0 ? "200px" : "170px" }} /> : null}</span></div>)}</div>
));

/* Auto-management -------------------------------------------------------------------------------------------------------------- */

function AutoManagement({ summary, pull, locale, openIntegrations }: { summary: Summary; pull: PullRequest; locale: string; openIntegrations: (styleId?: string) => void }): JSX.Element {
  const [isOpen, setOpen] = useState(false);
  const { watching, styles, manageFailure } = pull.inputs;
  const finished = finishedNote(summary, locale);
  if (finished) return <p class="gh-text">{finished}</p>;
  const choices = styleChoices(summary, styles);
  const chosen = choices.find(({ isChosen }) => isChosen)!;
  const isOn = watching && summary.autoManage;
  return (
    <div class="gh-box gh-manage">
      <div class="gh-manage-head">
        <span class={`gh-line-icon${isOn ? " is-on" : " is-quiet"}`}><Icon name="sparkles" size={12} /></span>
        <div class="gh-manage-text">
          <span class={watching ? "gh-label" : "gh-label is-locked"} title={t("hud.github.pr.follow.detail")}>{t("hud.github.pr.follow.title")}</span>
          {watching ? <MenuButton class="gh-style" label={t("hud.github.pr.follow.mode")} items={choices.map(({ id, menuTitle, isChosen }) => ({ label: menuTitle, checked: isChosen, onSelect: () => pull.manage({ styleId: id }) }))}>{chosen.menuTitle}<Icon name="chevron.down" size={9} /></MenuButton>
            : <p class="gh-text">{t("hud.github.pr.follow.detail")}</p>}
        </div>
        {watching ? <button type="button" class={`gh-settings${summary.note && !isOpen ? " has-note" : ""}`} aria-expanded={isOpen} title={t("hud.github.pr.follow.settings")} aria-label={t("hud.github.pr.follow.settings")} onClick={() => setOpen(!isOpen)}><Icon name={isOpen ? "chevron.up" : "slider.horizontal.3"} size={12} /></button> : null}
        {/* It shows what the Host says: a refusal puts it back. */}
        <button type="button" class="gh-switch" role="switch" aria-checked={isOn} aria-label={t("hud.github.pr.follow.title")} disabled={!watching} onClick={() => pull.manage({ on: !isOn })}><span /></button>
      </div>
      {watching ? null : <p class="gh-text gh-off">{t("hud.github.pr.follow.watchingOff")} <TextButton onClick={() => openIntegrations()}>{t("hud.github.pr.follow.openIntegrations")}</TextButton></p>}
      {isOn && summary.autoManagePaused ? <div class="gh-paused"><Line symbol="pause.circle.fill" color="var(--ds-color-warning-text)"><p class="gh-text">{t("hud.github.pr.follow.paused")}</p></Line><TextButton onClick={() => pull.manage({ on: true })}>{t("hud.github.pr.follow.resume")}</TextButton></div> : null}
      {watching && isOpen ? (
        <div class="gh-manage-more">
          {chosen.preview ? <p class="gh-preview"><span>{chosen.preview}</span><TextButton title={t("hud.github.pr.follow.style.edit.accessibility", chosen.name)} aria-label={t("hud.github.pr.follow.style.edit.accessibility", chosen.name)} onClick={() => openIntegrations(chosen.id)}>{t("hud.github.pr.follow.style.edit")}</TextButton></p> : null}
          <NoteField saved={summary.note ?? ""} onSave={(note) => pull.manage({ note })} />
        </div>
      ) : null}
      {manageFailure === undefined ? null : <div title={manageFailure.trim()} role="alert"><Line symbol="exclamationmark.triangle.fill" color="var(--ds-color-destructive-text)"><p class="gh-text">{t("hud.github.pr.follow.failed")}</p></Line></div>}
    </div>
  );
}

/** Saved on Return, on leaving the field, once typing pauses, and when the popover closes: nothing typed is lost. */
function NoteField({ saved, onSave }: { saved: string; onSave: (note: string) => void }): JSX.Element {
  const [text, setText] = useState(saved);
  const committed = useRef(saved);
  const latest = useRef({ text, onSave });
  latest.current = { text, onSave };
  const commit = (): void => {
    const words = latest.current.text.trim();
    if (words === committed.current.trim()) return;
    committed.current = words;
    latest.current.onSave(words);
  };
  useEffect(() => {
    // The Host's own value replaces what the user has not changed.
    if (latest.current.text === committed.current) setText(saved);
    committed.current = saved;
  }, [saved]);
  useEffect(() => {
    const timer = setTimeout(commit, NOTE_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => commit, []);
  return (
    <label class="gh-note-field">
      <span class="gh-meta">{t("hud.github.pr.follow.note.title")}<span>{t("hud.github.pr.follow.note.optional")}</span></span>
      <input
        value={text} placeholder={t("hud.github.pr.follow.note.placeholder")} onInput={(event) => setText(clamped(event.currentTarget.value, NOTE_MAX))} onBlur={commit}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) commit(); }}
      />
    </label>
  );
}
