/**
 * The main agent's question, in the middle of the display the user works on (`PickyMainQuestionPanelView`). It fills a window of its own,
 * which the shell needs to be: 380 CSS pixels wide, transparent, without a frame, above other apps' windows and one level below the
 * overlay, on every virtual desktop, and out of Picky's own screenshots. It takes the keyboard when it is shown and gives it back when it
 * goes, without making Picky the active app for the user. `questionPanelWindow` (geometry/displays.ts) says where it stands.
 */
import type { JSX, RefObject, TargetedPointerEvent } from "preact";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "preact/hooks";
import type { PickyExtensionUiRequest } from "@src/protocol";
import { t } from "../../i18n";
import { Icon } from "../../icon/Icon";
import { Markdown } from "../../room/markdown/Markdown";
import {
  allowsOther, CANCELLED_ANSWER, displayAnswer, formAnswerPayload, formQuestionKey, inlineQuestionMarkdown, isOptionSelected, isOtherSelected, isQuestionRequired, OTHER_SENTINEL, selectOption,
  showsQuestionDescription, usesSteps, type FormQuestion, type FormState,
} from "../../room/policy/question";
import type { Size } from "../geometry/rect";
import { acceptsVoiceAnswer, canGoOn, isLastStep, panelKey, reducePanel, secondsLeft, vaultApproval, type PanelEvent, type PanelState } from "../model/question-panel";

export interface QuestionPanelProps {
  /** `main.question`. Null while nothing is asked. */
  readonly request: PickyExtensionUiRequest | null;
  readonly agentName: string;
  /** Resolves to why the answer was not taken, or to undefined. */
  readonly onAnswer: (requestId: string, value: unknown) => Promise<string | undefined>;
  /** The room the panel wants, with its shadow. The window may be lower: then the form scrolls earlier. */
  readonly onSize: (size: Size) => void;
  /** Whether the window is up. It goes the moment an answer is sent, and comes back when it was not taken. */
  readonly onShown: (isShown: boolean) => void;
  /** The grip was dragged this far since the last call, in CSS pixels. */
  readonly onMove: (by: { x: number; y: number }) => void;
  readonly onOpenLink: (url: string) => void;
}

const PANEL_WIDTH = 380;
const SHADOW_ROOM = 20;
const TALLEST_FORM = 420;
const isField = (target: EventTarget | null): boolean => target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;

export function QuestionPanel({ request, onAnswer, onShown, ...rest }: QuestionPanelProps): JSX.Element | null {
  const [state, send] = useReducer(reducePanel, undefined, (): PanelState | undefined => reducePanel(undefined, { type: "asked", request }));
  useLayoutEffect(() => send({ type: "asked", request }), [request]);
  const latest = useRef(state);
  latest.current = state;
  const isShown = state !== undefined && !state.isSending;
  useLayoutEffect(() => onShown(isShown), [isShown]);

  const answer = async (value: unknown): Promise<void> => {
    const { current } = latest;
    if (!current || current.isSending) return;
    const { id } = current.request;
    // Before the next drawing: a second press of a key must not send twice.
    latest.current = { ...current, isSending: true };
    send({ type: "sent" });
    const reason = await onAnswer(id, value).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
    if (reason !== undefined) send({ type: "refused", requestId: id, reason });
  };
  const goOn = (): void => {
    const { current } = latest;
    if (!current || !canGoOn(current)) return;
    if (isLastStep(current)) void answer(formAnswerPayload(current.form, current.request.questions ?? []));
    else send({ type: "next" });
  };
  const skip = (): void => void answer(CANCELLED_ANSWER);

  useEffect(() => {
    if (!isShown) return;
    const onKey = (event: KeyboardEvent): void => {
      const key = panelKey(event, isField(event.target));
      if (key === undefined) return;
      // Return on a button that has the focus presses that button: "Deny" must not turn into "Allow".
      if (key === "goOn" && event.target instanceof Element && event.target.closest(".ov-q-foot, .ov-q-chip")) return;
      event.preventDefault();
      if (key === "skip") skip();
      else if (key === "goOn") goOn();
      else send({ type: "picked", number: key.pick });
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [isShown]);

  return state && isShown ? <Panel key={state.request.id} state={state} send={send} onGoOn={goOn} onSkip={skip} {...rest} /> : null;
}

interface PanelProps extends Pick<QuestionPanelProps, "agentName" | "onSize" | "onMove" | "onOpenLink"> {
  state: PanelState;
  send: (event: PanelEvent) => void;
  onGoOn: () => void;
  onSkip: () => void;
}

/** Question copy is a label: bold, code and links, no blocks. */
const Words = ({ text, class: name, onOpenLink }: { text: string; class: string; onOpenLink?: (url: string) => void }): JSX.Element => <Markdown class={name} form="message" text={inlineQuestionMarkdown(text)} {...(onOpenLink ? { onOpenExternal: onOpenLink } : {})} />;

function Panel({ state, send, agentName, onSize, onMove, onOpenLink, onGoOn, onSkip }: PanelProps): JSX.Element {
  const { request, form, step } = state;
  const card = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  usePanelSize(card, scroll, body, onSize);
  useLayoutEffect(() => card.current!.focus({ preventScroll: true }), []);
  useLayoutEffect(() => { scroll.current!.scrollTop = 0; }, [step]);

  const questions = request.questions ?? [];
  const isStepped = usesSteps(questions);
  const current = questions[step];
  const vault = vaultApproval(request);
  const title = request.title ?? request.prompt ?? (questions.length === 1 ? questions[0]!.prompt ?? questions[0]!.label : undefined);
  const asker = t("hud.question.mainAsks", agentName);
  return (
    <div class="ov-question">
      <div ref={card} class="ov-q-card" role="dialog" aria-label={asker} tabIndex={-1}>
        <Grip onMove={onMove} />
        <header class="ov-q-head">
          <Icon name="questionmark.circle.fill" size={11} />
          <span title={agentName}>{asker}</span>
          {isStepped && <b aria-label={t("hud.question.step", step + 1, questions.length)}>{step + 1} / {questions.length}</b>}
        </header>
        <div ref={scroll} class="ov-q-scroll">
          <div ref={body} class="ov-q-body">
            <div class="ov-q-title">
              {title && <Words class="ov-q-name" text={title} onOpenLink={onOpenLink} />}
              {request.prompt && request.prompt !== title && <Words class="ov-q-more" text={request.prompt} onOpenLink={onOpenLink} />}
              {request.description && showsQuestionDescription(isStepped, step) && <Words class="ov-q-more" text={request.description} onOpenLink={onOpenLink} />}
            </div>
            {(vault?.showsChoice ?? true) && (
              <>
                {isStepped && <div class="ov-q-progress" aria-hidden="true">{questions.map((_, index) => <i key={index} data-place={index < step ? "done" : index === step ? "now" : undefined} />)}</div>}
                {step > 0 && <div class="ov-q-chips">{questions.slice(0, step).map((question, index) => <EarlierAnswer key={index} form={form} question={question} index={index} onJump={() => send({ type: "jumped", step: index })} />)}</div>}
                {current
                  ? <Question key={step} question={current} index={step} form={form} showsPrompt={isStepped || request.title !== undefined} onChange={(next) => send({ type: "changed", form: next })} onGoOn={onGoOn} />
                  : <p class="ov-q-more">{t("hud.questions.none")}</p>}
              </>
            )}
          </div>
        </div>
        <footer class="ov-q-foot">
          {acceptsVoiceAnswer(request) && <p class="ov-q-voice"><Icon name="mic" size={10} />{t("hud.question.voiceHint")}</p>}
          <div class="ov-q-buttons">
            <Status state={state} deadline={vault?.deadline} />
            {step === 0 && <button type="button" class="ov-q-button" data-role="ghost" onClick={onSkip}>{t(vault ? "vault.approval.deny" : "hud.question.skip")}<kbd class="ov-q-key" aria-hidden="true">esc</kbd></button>}
            {step > 0 && <button type="button" class="ov-q-button" data-role="secondary" onClick={() => send({ type: "back" })}>{t("hud.question.previous")}</button>}
            {isLastStep(state)
              ? <button type="button" class="ov-q-button" data-role="primary" disabled={!canGoOn(state)} aria-label={vault?.allowTitle ?? t("hud.question.submit.accessibility")} onClick={onGoOn}>{vault?.allowTitle ?? t("hud.question.submit")}</button>
              : <button type="button" class="ov-q-button" data-role="primary" disabled={!canGoOn(state)} aria-label={t("hud.question.next.accessibility")} onClick={onGoOn}>{t("hud.question.next")}</button>}
          </div>
        </footer>
      </div>
    </div>
  );
}

/** What the panel would be without a window that holds it in: only the form gives way, and never shows more than its most. */
function usePanelSize(card: RefObject<HTMLElement | null>, scroll: RefObject<HTMLElement | null>, body: RefObject<HTMLElement | null>, onSize: (size: Size) => void): void {
  const last = useRef(0);
  useLayoutEffect(() => {
    const report = (): void => {
      const height = Math.ceil(card.current!.offsetHeight - scroll.current!.offsetHeight + Math.min(body.current!.offsetHeight, TALLEST_FORM) + SHADOW_ROOM);
      if (height === last.current) return;
      last.current = height;
      onSize({ width: PANEL_WIDTH, height });
    };
    report();
    const observer = new ResizeObserver(report);
    for (const node of [card, body]) observer.observe(node.current!);
    return () => observer.disconnect();
  }, []);
}

/** The window follows the pointer, so its own coordinates stand still under it: the screen's do not. */
function Grip({ onMove }: Pick<QuestionPanelProps, "onMove">): JSX.Element {
  const last = useRef<{ x: number; y: number } | undefined>(undefined);
  const onPointerDown = (event: TargetedPointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    last.current = { x: event.screenX, y: event.screenY };
  };
  const onPointerMove = ({ screenX: x, screenY: y }: PointerEvent): void => {
    const from = last.current;
    if (!from || (from.x === x && from.y === y)) return;
    last.current = { x, y };
    onMove({ x: x - from.x, y: y - from.y });
  };
  const end = (): void => { last.current = undefined; };
  return <div class="ov-q-grip" aria-hidden="true" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={end} onLostPointerCapture={end}><i /></div>;
}

function Status({ state, deadline }: { state: PanelState; deadline: number | undefined }): JSX.Element {
  if (state.error !== undefined) return <span class="ov-q-status" data-tone="error" role="alert" title={state.error} aria-label={t("hud.question.deliveryFailed", state.error)}>{t("hud.question.sendFailed")}</span>;
  if (!canGoOn(state)) return <span class="ov-q-status" data-tone="error">{t("hud.question.required")}</span>;
  return deadline === undefined ? <span class="ov-q-status" /> : <Countdown deadline={deadline} />;
}

function Countdown({ deadline }: { deadline: number }): JSX.Element {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const seconds = secondsLeft(deadline, now);
  return <span class="ov-q-status">{seconds > 0 && <><Icon name="timer" size={11} />{t(seconds === 1 ? "vault.approval.deadline.one" : "vault.approval.deadline.other", seconds)}</>}</span>;
}

function EarlierAnswer({ form, question, index, onJump }: { form: FormState; question: FormQuestion; index: number; onJump: () => void }): JSX.Element {
  const answer = displayAnswer(form, question, index);
  return <button type="button" class="ov-q-chip" onClick={onJump}><span>{(question.label ?? question.prompt ?? "").trim() || formQuestionKey(question, index)}</span><b>{answer ? (answer.more > 0 ? t("hud.question.answerMore", answer.first, answer.more) : answer.first) : "\u2014"}</b></button>;
}

interface QuestionProps {
  question: FormQuestion;
  index: number;
  form: FormState;
  /** A single question whose prompt is the panel's title already does not say it twice. */
  showsPrompt: boolean;
  onChange: (form: FormState) => void;
  onGoOn: () => void;
}

function Question({ question, index, form, showsPrompt, onChange, onGoOn }: QuestionProps): JSX.Element {
  const key = formQuestionKey(question, index);
  const prompt = showsPrompt ? (question.prompt ?? question.label ?? "").trim() : "";
  const isRequiredText = question.type === "text" && isQuestionRequired(question);
  const hint = question.type === "checkbox" ? t("hud.question.hint.multiple") : isRequiredText ? t("hud.question.hint.required") : undefined;
  const options = question.options ?? [];
  const field = (held: "text" | "other", label: string): JSX.Element => <Field value={form[held][key] ?? ""} label={label} placeholder={(held === "text" ? question.placeholder : undefined) ?? t("hud.question.responsePlaceholder")} takesFocus={held === "other"} onInput={(value) => onChange({ ...form, [held]: { ...form[held], [key]: value } })} onGoOn={onGoOn} />;
  const isOther = isOtherSelected(form, question, key);
  const pick = (value: string) => (): void => onChange(selectOption(form, question, key, value));
  return (
    <div class="ov-q-question">
      {(prompt !== "" || hint !== undefined) && <div class="ov-q-prompt">{prompt !== "" && <Words class="ov-q-ask" text={prompt} />}{hint !== undefined && <em data-tone={isRequiredText ? "error" : undefined}>{hint}</em>}</div>}
      {question.type === "text" ? field("text", prompt || question.label || question.prompt || t("hud.question.responsePlaceholder")) : (
        <div class="ov-q-options" role={question.type === "radio" ? "radiogroup" : "group"} aria-label={question.prompt ?? question.label}>
          {options.map(({ value, label, description }, at) => <Option key={value} kind={question.type} label={label} description={description} isSelected={isOptionSelected(form, question, key, value)} number={at + 1} onPick={pick(value)} />)}
          {allowsOther(question) && <Option kind={question.type} label={t("hud.question.other")} isSelected={isOther} isQuiet number={options.length + 1} onPick={pick(OTHER_SENTINEL)}>{isOther && field("other", t("hud.question.other"))}</Option>}
        </div>
      )}
    </div>
  );
}

function Option({ kind, label, description, isSelected, isQuiet = false, number, onPick, children }: { kind: FormQuestion["type"]; label: string; description?: string | undefined; isSelected: boolean; isQuiet?: boolean; number: number; onPick: () => void; children?: JSX.Element | false }): JSX.Element {
  return (
    <div class="ov-q-option" data-selected={isSelected || undefined} data-quiet={isQuiet || undefined}>
      <button type="button" role={kind === "radio" ? "radio" : "checkbox"} aria-checked={isSelected} onClick={onPick}>
        <i class="ov-q-mark" data-kind={kind}>{kind === "checkbox" && isSelected && <Icon name="checkmark" size={8} variant="filled" />}</i>
        <span><Words class="ov-q-label" text={label} />{description && <Words class="ov-q-note" text={description} />}</span>
        {number <= 9 && <kbd class="ov-q-key" aria-hidden="true">{number}</kbd>}
      </button>
      {children}
    </div>
  );
}

function Field({ value, label, placeholder, takesFocus, onInput, onGoOn }: { value: string; label: string; placeholder: string; takesFocus: boolean; onInput: (value: string) => void; onGoOn: () => void }): JSX.Element {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { if (takesFocus) box.current!.focus(); }, []);
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    onGoOn();
  };
  return <input ref={box} class="ov-q-field" type="text" value={value} aria-label={label} placeholder={placeholder} onInput={(event) => onInput(event.currentTarget.value)} onKeyDown={onKeyDown} />;
}
