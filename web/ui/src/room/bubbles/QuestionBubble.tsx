/**
 * Extension-UI question bubble.
 * Source: docs/prototypes/picky-ask-question (P1-P4) and the Mac form policy in
 * Picky/PickyAskUserQuestionForm.swift, so the phone and the HUD ask the same way.
 *
 * A waiting question is the next thing to do, not a warning: neutral surface,
 * accent border, one primary action. Two or more questions are answered one at
 * a time. An answered askUserQuestion keeps its form on screen, locked, so the
 * context behind the choice stays readable; the header folds it to one line.
 * Other answered or skipped questions collapse to one line that carries the
 * answer summary and expand on tap, with no controls redrawn. What the user picked or typed
 * in an unanswered question is kept per request while the bubble is off screen
 * (`policy/question-drafts.ts`). What it asks and offers takes inline markdown only.
 */
import { Fragment } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren, JSX, TargetedEvent } from "preact";

import type { PickyExtensionUiRequest, PickyQuestionAnswerRow, PickyQuestionAnswerValues } from "@src/protocol";
import { CheckCircle, Checkmark, ChevronDown, ChevronRight, MinusCircle, QuestionCircle } from "../icons";
import { t } from "../i18n";
import { Markdown } from "../markdown/Markdown";
import { questionDrafts } from "../policy/question-drafts";
import {
  CANCELLED_ANSWER,
  OTHER_SENTINEL,
  allowsOther,
  answerSummary,
  answerableMethod,
  answeredFormState,
  canShowAnsweredForm,
  displayAnswer,
  formAnswerPayload,
  formQuestionKey,
  inlineQuestionMarkdown,
  isOptionSelected,
  isOtherSelected,
  isPrimaryEnabled,
  isQuestionRequired,
  optionsLayout,
  seedFormState,
  selectOption,
  showsQuestionDescription,
  usesSteps,
  type FormQuestion,
  type FormState,
} from "../policy/question";

export interface QuestionBubbleProps {
  request: PickyExtensionUiRequest;
  /** False once the daemon moved on: the bubble collapses into its answered form. */
  active: boolean;
  /** What the user answered, for the collapsed summary. Absent on skipped questions. */
  answerRows?: PickyQuestionAnswerRow[];
  /** The submitted askUserQuestion picks, which keep the answered form on screen. */
  answerValues?: PickyQuestionAnswerValues;
  /** The question was closed without an answer. */
  cancelled?: boolean;
  onAnswer: (value: unknown) => Promise<boolean>;
  /** Opens an http(s) link in the title, body or description. */
  onOpenExternal?: ((url: string) => void) | undefined;
  onOpenFile?: ((path: string) => void) | undefined;
  /** First in the line of the buttons: what Return does, or in its place a failure to send. With it the bubble itself can take the keyboard. */
  note?: QuestionNote | undefined;
}

export type QuestionNote = (says: ComponentChildren, hasOwnDeadline?: boolean) => ComponentChildren;

/** Question copy is a label: inline markdown only, so block syntax is dropped (`PickyQuestionMarkdown`). Inside a button nothing else can be pressed. */
function QuestionText({ text, line = "text", onOpenExternal, onOpenFile }: { text: string; line?: "text" | "label" } & Pick<QuestionBubbleProps, "onOpenExternal" | "onOpenFile">): JSX.Element {
  return <Markdown class="md md--inline" line={line} text={inlineQuestionMarkdown(text)} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />;
}

export function QuestionBubble({
  request,
  active,
  answerRows,
  answerValues,
  cancelled,
  onAnswer,
  onOpenExternal,
  onOpenFile,
  note,
}: QuestionBubbleProps): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sent, setSent] = useState(false);
  const [lastValue, setLastValue] = useState<unknown>(undefined);
  // What was picked or typed before this bubble left the screen comes back with it.
  const [draft] = useState(() => (active ? questionDrafts.draft(request.id) : undefined));
  const [text, setText] = useState(draft?.text ?? request.text ?? "");
  const [form, setForm] = useState<FormState>(() => draft?.form ?? seedFormState(request.questions ?? []));
  const [step, setStep] = useState(draft?.step ?? 0);
  const otherField = useRef<HTMLInputElement | null>(null);
  const method = answerableMethod(request);
  const settled = useRef(false);
  const mounted = useRef(false);

  // The draft follows the edits, at once: the bubble may be gone by the next frame. It is dropped once the question closes or the
  // answer is taken.
  useLayoutEffect(() => {
    if (!active) {
      questionDrafts.removeDraft(request.id);
      return;
    }
    // The first run is the state the bubble started with, which is not an edit.
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (settled.current) return;
    questionDrafts.setDraft(request.id, { text, form, step });
  }, [active, request.id, text, form, step]);

  async function send(value: unknown): Promise<void> {
    setSubmitting(true);
    setFailed(false);
    setLastValue(value);
    const ok = await onAnswer(value);
    setSubmitting(false);
    setFailed(!ok);
    // Taken, it stays locked until the daemon closes the question.
    setSent(ok);
    if (ok) {
      settled.current = true;
      questionDrafts.removeDraft(request.id);
    }
  }

  if (!active && canShowAnsweredForm(request, answerValues, cancelled === true)) {
    return <AnsweredQuestion request={request} values={answerValues} answerRows={answerRows} />;
  }

  if (!active) {
    return (
      <ClosedQuestion
        request={request}
        answerRows={answerRows}
        cancelled={cancelled === true}
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
      />
    );
  }

  const questions = request.questions ?? [];
  const options = request.options ?? [];
  const layout = optionsLayout(options);
  const disabled = submitting || sent;
  const stepped = method === "askUserQuestion" && usesSteps(questions);
  const stepIndex = Math.min(step, Math.max(questions.length - 1, 0));
  const current = method === "askUserQuestion" ? questions[stepIndex] : undefined;
  const isLastStep = stepIndex >= questions.length - 1;
  const primaryEnabled = isPrimaryEnabled(form, questions, stepIndex);
  // A single question needs no second heading: its prompt is the title.
  const heading = request.title ?? (stepped || !current ? undefined : current.prompt ?? current.label);
  const promptIsHeading = request.title === undefined && !stepped;

  const failure = failed ? (
    <div class="q-failed">
      <span class="q-failed-text">{t("hud.question.sendFailed")}</span>
      <button class="q-link" type="button" onClick={() => void send(lastValue)}>
        {t("hud.error.retry")}
      </button>
    </div>
  ) : null;

  function skipButton(): JSX.Element {
    return (
      <button class="q-btn is-ghost" type="button" disabled={disabled} onClick={() => void send(CANCELLED_ANSWER)}>
        {t("hud.question.skip")}
      </button>
    );
  }

  function primaryLabel(label: string): JSX.Element {
    return (
      <Fragment>
        {submitting ? <span class="q-spinner" aria-hidden="true" /> : null}
        <span>{label}</span>
      </Fragment>
    );
  }

  return (
    <div
      class={`q-bubble${disabled ? " is-sending" : ""}`}
      data-question-id={request.id}
      tabIndex={note ? -1 : undefined}
    >
      <div class="q-header">
        <QuestionCircle class="q-head-icon" />
        <span class="q-status">{t("hud.question.needed")}</span>
        {stepped ? (
          <span class="q-step" role="img" aria-label={t("hud.question.step", stepIndex + 1, questions.length)}>
            {`${stepIndex + 1} / ${questions.length}`}
          </span>
        ) : null}
      </div>
      {heading ? (
        <div class="q-title">
          <QuestionText text={heading} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />
        </div>
      ) : null}
      {request.prompt && request.prompt !== heading ? (
        <div class="q-body">
          <QuestionText text={request.prompt} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />
        </div>
      ) : null}
      {request.description && showsQuestionDescription(stepped, stepIndex) ? (
        <div class="q-description">
          <QuestionText text={request.description} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />
        </div>
      ) : null}

      {method === null ? (
        // A method this phone cannot draw still has to be closable, or the Pickle waits for it forever.
        <div class="q-foot">
          {note?.(failure)}
          <button class="q-btn is-ghost" type="button" disabled={disabled} onClick={() => void send(CANCELLED_ANSWER)}>
            {t("common.dismiss")}
          </button>
        </div>
      ) : null}

      {method === "confirm" ? (
        <div class="q-foot">
          {note?.(failure ?? t("hud.question.allow"))}
          <button class="q-btn is-ghost" type="button" disabled={disabled} onClick={() => void send(CANCELLED_ANSWER)}>
            {t("common.cancel")}
          </button>
          <button class="q-btn is-primary" type="button" disabled={disabled} onClick={() => void send(true)}>
            {primaryLabel(t("hud.question.allow"))}
          </button>
        </div>
      ) : null}

      {method === "select" && layout === "inlineRow" ? (
        <div class="q-chips">
          {options.map((option) => (
            <button key={option} class="q-chip-btn" type="button" disabled={disabled} onClick={() => void send(option)}>
              {option}
            </button>
          ))}
          {skipButton()}
        </div>
      ) : null}

      {method === "select" && layout === "stacked" ? (
        <Fragment>
          <div class="q-opts" role="radiogroup">
            {options.map((option) => (
              <button
                key={option}
                class="q-opt"
                type="button"
                role="radio"
                aria-checked={false}
                disabled={disabled}
                onClick={() => void send(option)}
              >
                <span class="q-ind is-radio" aria-hidden="true" />
                <span class="q-opt-text">
                  <span class="q-opt-label"><QuestionText line="label" text={option} /></span>
                </span>
              </button>
            ))}
          </div>
          <div class="q-foot">{note?.(failure)}{skipButton()}</div>
        </Fragment>
      ) : null}

      {method === "input" || method === "editor" ? (
        <Fragment>
          <input
            class="q-field"
            type="text"
            value={text}
            aria-label={request.title ?? request.prompt ?? t("hud.question.responsePlaceholder")}
            placeholder={t("hud.question.responsePlaceholder")}
            disabled={disabled}
            onInput={(event: TargetedEvent<HTMLInputElement>) => setText(event.currentTarget.value)}
          />
          <div class="q-foot">
            {note?.(failure ?? t("hud.question.submit"))}
            {skipButton()}
            <button
              class="q-btn is-primary"
              type="button"
              disabled={disabled || text.trim().length === 0}
              onClick={() => void send(text.trim())}
            >
              {primaryLabel(t("hud.question.submit"))}
            </button>
          </div>
        </Fragment>
      ) : null}

      {method === "askUserQuestion" ? (
        <Fragment>
          {stepped ? (
            <Fragment>
              <div class="q-progress" aria-hidden="true">
                {questions.map((question, index) => (
                  <span
                    key={formQuestionKey(question, index)}
                    class={index < stepIndex ? "is-done" : index === stepIndex ? "is-current" : ""}
                  />
                ))}
              </div>
              {stepIndex > 0 ? (
                <div class="q-prev">
                  {questions.slice(0, stepIndex).map((question, index) => (
                    <button
                      key={formQuestionKey(question, index)}
                      class="q-chip"
                      type="button"
                      disabled={disabled}
                      onClick={() => setStep(index)}
                    >
                      {chipText(form, question, index)}
                    </button>
                  ))}
                </div>
              ) : null}
            </Fragment>
          ) : null}

          {current ? (
            <QuestionFields
              question={current}
              index={stepIndex}
              form={form}
              disabled={disabled}
              hidePrompt={promptIsHeading}
              otherField={otherField}
              onChange={setForm}
            />
          ) : (
            <div class="q-description">{t("hud.question.empty")}</div>
          )}

          <div class="q-foot">
            {note?.(failure ?? (primaryEnabled ? t(stepped && !isLastStep ? "hud.question.next" : "hud.question.submit") : null))}
            {!primaryEnabled && !(note && failed) ? <span class="q-foot-hint">{t("hud.question.required")}</span> : null}
            {stepped && stepIndex > 0 ? (
              <button class="q-btn is-secondary" type="button" disabled={disabled} onClick={() => setStep(stepIndex - 1)}>
                {t("hud.question.previous")}
              </button>
            ) : null}
            {stepped ? null : skipButton()}
            {stepped && !isLastStep ? (
              <button
                class="q-btn is-primary"
                type="button"
                disabled={disabled || !primaryEnabled}
                onClick={() => setStep(stepIndex + 1)}
              >
                {t("hud.question.next")}
              </button>
            ) : (
              <button
                class="q-btn is-primary"
                type="button"
                disabled={disabled || !primaryEnabled}
                onClick={() => void send(formAnswerPayload(form, questions))}
              >
                {primaryLabel(t("hud.question.submit"))}
              </button>
            )}
          </div>
        </Fragment>
      ) : null}

      {note && !(method === "select" && layout === "inlineRow") ? null : failure}
    </div>
  );
}

/** An answered step: its name, and the answer, "—" for one that was left empty. */
function chipText(form: FormState, question: FormQuestion, index: number): JSX.Element {
  const answer = displayAnswer(form, question, index);
  return (
    <Fragment>
      <span class="q-chip-label">{(question.label ?? question.prompt ?? "").trim() || formQuestionKey(question, index)}</span>
      <span class="q-chip-value">{answer ? (answer.more > 0 ? t("hud.question.answerMore", answer.first, answer.more) : answer.first) : "—"}</span>
    </Fragment>
  );
}

interface QuestionFieldsProps {
  question: FormQuestion;
  index: number;
  form: FormState;
  disabled: boolean;
  /** The bubble already shows this question's prompt as its title. */
  hidePrompt: boolean;
  otherField: { current: HTMLInputElement | null };
  onChange: (next: (state: FormState) => FormState) => void;
}

/** One askUserQuestion question: its prompt line, its hint, and its control. */
function QuestionFields({ question, index, form, disabled, hidePrompt, otherField, onChange }: QuestionFieldsProps): JSX.Element {
  const key = formQuestionKey(question, index);
  const prompt = hidePrompt ? undefined : question.prompt ?? question.label;
  const hint =
    question.type === "checkbox"
      ? { text: t("hud.question.hint.multiple"), required: false }
      : question.type === "text" && isQuestionRequired(question)
        ? { text: t("hud.question.hint.required"), required: true }
        : undefined;
  const otherSelected = isOtherSelected(form, question, key);
  const role = question.type === "radio" ? "radio" : "checkbox";

  // The field opens inside the row it belongs to, so typing starts there: with the first letter, also one typed before the next paint.
  useLayoutEffect(() => {
    if (otherSelected) otherField.current?.focus();
  }, [otherSelected, key, otherField]);

  function indicator(selected: boolean): JSX.Element {
    return (
      <span class={`q-ind ${question.type === "radio" ? "is-radio" : "is-check"}`} aria-hidden="true">
        {question.type === "checkbox" && selected ? <Checkmark size={9} /> : null}
      </span>
    );
  }

  return (
    <div class="q-q">
      {prompt || hint ? (
        <div class="q-prompt-row">
          {prompt ? <span class="q-prompt"><QuestionText text={prompt} /></span> : null}
          {hint ? <span class={`q-hint${hint.required ? " is-required" : ""}`}>{hint.text}</span> : null}
        </div>
      ) : null}

      {question.type === "text" ? (
        <input
          class="q-field"
          type="text"
          aria-label={question.prompt ?? question.label ?? question.placeholder ?? t("hud.question.responsePlaceholder")}
          placeholder={question.placeholder ?? t("hud.question.responsePlaceholder")}
          value={form.text[key] ?? ""}
          disabled={disabled}
          onInput={(event: TargetedEvent<HTMLInputElement>) => {
            const value = event.currentTarget.value;
            onChange((state) => ({ ...state, text: { ...state.text, [key]: value } }));
          }}
        />
      ) : (
        <div class="q-opts" role={question.type === "radio" ? "radiogroup" : "group"}>
          {(question.options ?? []).map((option) => {
            const selected = isOptionSelected(form, question, key, option.value);
            return (
              <button
                key={option.value}
                class={`q-opt${selected ? " is-selected" : ""}`}
                type="button"
                role={role}
                aria-checked={selected}
                disabled={disabled}
                onClick={() => onChange((state) => selectOption(state, question, key, option.value))}
              >
                {indicator(selected)}
                <span class="q-opt-text">
                  <span class="q-opt-label"><QuestionText line="label" text={option.label} /></span>
                  {option.description ? <span class="q-opt-desc"><QuestionText line="label" text={option.description} /></span> : null}
                </span>
              </button>
            );
          })}
          {allowsOther(question) ? (
            <div class={`q-other${otherSelected ? " is-selected" : ""}`}>
              <button
                class={`q-opt is-other${otherSelected ? " is-selected" : ""}`}
                type="button"
                role={role}
                aria-checked={otherSelected}
                disabled={disabled}
                onClick={() => onChange((state) => selectOption(state, question, key, OTHER_SENTINEL))}
              >
                {indicator(otherSelected)}
                <span class="q-opt-text">
                  <span class="q-opt-label">{t("hud.question.other")}</span>
                </span>
              </button>
              {otherSelected ? (
                <input
                  class="q-field q-other-field"
                  type="text"
                  ref={otherField}
                  aria-label={`${question.prompt ?? question.label ?? ""} ${t("hud.question.other")}`.trim()}
                  placeholder={t("hud.question.responsePlaceholder")}
                  value={form.other[key] ?? ""}
                  disabled={disabled}
                  onInput={(event: TargetedEvent<HTMLInputElement>) => {
                    const value = event.currentTarget.value;
                    onChange((state) => ({ ...state, other: { ...state.other, [key]: value } }));
                  }}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

interface ClosedQuestionProps {
  request: PickyExtensionUiRequest;
  answerRows?: PickyQuestionAnswerRow[];
  cancelled: boolean;
  expanded: boolean;
  onToggle: () => void;
}

/**
 * History: what was asked and what was answered. Expanding shows the recorded
 * answer rows, never the controls again, so an old question can't be re-answered.
 */
function ClosedQuestion({ request, answerRows, cancelled, expanded, onToggle }: ClosedQuestionProps): JSX.Element {
  const rows = cancelled ? [] : answerRows ?? [];
  const [only, another] = request.questions ?? [];
  const title = request.title?.trim() || (another ? undefined : only?.prompt ?? only?.label);
  // Open, the line says what was asked: the answers are right under it.
  const summary = (expanded ? null : answerSummary(rows)) ?? title ?? request.prompt;
  return (
    <div class={`q-bubble is-closed${cancelled ? " is-skipped" : ""}`}>
      <button
        class="q-collapse"
        type="button"
        aria-expanded={expanded}
        title={t(expanded ? "hud.question.collapse" : "hud.question.expand")}
        onClick={onToggle}
      >
        {cancelled ? <MinusCircle class="q-head-icon" /> : <CheckCircle class="q-head-icon" size={13} />}
        <span class="q-status">{t(cancelled ? "hud.question.cancelled" : "hud.question.answered")}</span>
        {summary ? <span class="q-collapsed-title">· {summary}</span> : null}
        {expanded ? <ChevronDown class="q-chevron" /> : <ChevronRight class="q-chevron" />}
      </button>
      {expanded ? (
        rows.length > 0 ? (
          <dl class="q-answers">
            {rows.map((row, index) => (
              <Fragment key={`${row.label}-${index}`}>
                {row.label ? <dt>{row.label}</dt> : null}
                <dd class={row.label ? undefined : "is-wide"}>{row.value}</dd>
              </Fragment>
            ))}
          </dl>
        ) : (
          <div class="q-closed-body">
            {title ? <div class="q-closed-title"><QuestionText text={title} /></div> : null}
            {request.prompt && request.prompt !== title ? <div class="q-closed-text q-body"><QuestionText text={request.prompt} /></div> : null}
            {request.description ? <div class="q-closed-text q-description"><QuestionText text={request.description} /></div> : null}
          </div>
        )
      ) : null}
    </div>
  );
}

interface AnsweredQuestionProps {
  request: PickyExtensionUiRequest;
  values: PickyQuestionAnswerValues;
  answerRows?: PickyQuestionAnswerRow[] | undefined;
}

/**
 * The submitted form, locked: the same title, description, step bar and
 * options the user answered from, with the chosen rows marked and the others
 * dimmed. One chip per question switches which question is shown. Nothing here
 * can change the answer. Mirrors `PickyAskUserQuestionLockedFormBody`.
 */
function AnsweredQuestion({ request, values, answerRows }: AnsweredQuestionProps): JSX.Element {
  const questions = request.questions ?? [];
  const [collapsed, setCollapsed] = useState(false);
  const [viewed, setViewed] = useState(questions.length - 1);
  const form = answeredFormState(questions, values);
  const stepped = usesSteps(questions);
  const index = Math.min(Math.max(viewed, 0), questions.length - 1);
  const current = questions[index];
  // A blank title counts as none, as on the Mac.
  const title = request.title?.trim() || undefined;
  const heading = title ?? (stepped || !current ? undefined : current.prompt ?? current.label);
  const promptIsHeading = title === undefined && !stepped;
  // Folded, the line names the decision by its title, else by the answers (as the Mac does).
  const fallbackTitle = heading ?? answerSummary(answerRows) ?? request.prompt ?? "";
  return (
    <div class={`q-bubble is-answered${collapsed ? " is-closed" : ""}`} data-question-id={request.id}>
      <button
        class="q-collapse"
        type="button"
        aria-expanded={!collapsed}
        title={t(collapsed ? "hud.question.expand" : "hud.question.collapse")}
        onClick={() => setCollapsed(!collapsed)}
      >
        <CheckCircle class="q-head-icon" size={13} />
        <span class="q-status">{t("hud.question.answered")}</span>
        {collapsed && fallbackTitle ? <span class="q-collapsed-title">· {fallbackTitle}</span> : null}
        {collapsed ? <ChevronRight class="q-chevron" /> : <ChevronDown class="q-chevron" />}
      </button>
      {collapsed ? null : (
        <Fragment>
          {heading ? (
            <div class="q-title">
              <QuestionText text={heading} />
            </div>
          ) : null}
          {request.prompt && request.prompt !== heading ? (
            <div class="q-body">
              <QuestionText text={request.prompt} />
            </div>
          ) : null}
          {request.description && showsQuestionDescription(stepped, index, true) ? (
            <div class="q-description">
              <QuestionText text={request.description} />
            </div>
          ) : null}
          {stepped ? (
            <Fragment>
              <div class="q-progress" aria-hidden="true">
                {questions.map((question, step) => (
                  <span key={formQuestionKey(question, step)} class="is-done" />
                ))}
              </div>
              <div class="q-prev">
                {questions.map((question, step) => (
                  <button
                    key={formQuestionKey(question, step)}
                    class={`q-chip${step === index ? " is-viewing" : ""}`}
                    type="button"
                    aria-pressed={step === index}
                    onClick={() => setViewed(step)}
                  >
                    {chipText(form, question, step)}
                  </button>
                ))}
              </div>
            </Fragment>
          ) : null}
          {current ? <LockedFields question={current} index={index} form={form} hidePrompt={promptIsHeading} /> : null}
        </Fragment>
      )}
    </div>
  );
}

interface LockedFieldsProps {
  question: FormQuestion;
  index: number;
  form: FormState;
  hidePrompt: boolean;
}

function LockedFields({ question, index, form, hidePrompt }: LockedFieldsProps): JSX.Element {
  const key = formQuestionKey(question, index);
  const prompt = hidePrompt ? undefined : question.prompt ?? question.label;
  const typed = isOtherSelected(form, question, key) ? (form.other[key] ?? "").trim() : "";
  const role = question.type === "radio" ? "radio" : "checkbox";

  function row(rowKey: string, label: string, description: string | undefined, selected: boolean): JSX.Element {
    return (
      <div key={rowKey} class={`q-opt is-locked${selected ? " is-selected" : " is-unchosen"}`} role={role} aria-checked={selected} aria-disabled="true">
        <span class={`q-ind ${question.type === "radio" ? "is-radio" : "is-check"}`} aria-hidden="true">
          {question.type === "checkbox" && selected ? <Checkmark size={9} /> : null}
        </span>
        <span class="q-opt-text">
          <span class="q-opt-label"><QuestionText line="label" text={label} /></span>
          {description ? <span class="q-opt-desc"><QuestionText line="label" text={description} /></span> : null}
        </span>
      </div>
    );
  }

  return (
    <div class="q-q">
      {prompt ? (
        <div class="q-prompt-row">
          <span class="q-prompt"><QuestionText text={prompt} /></span>
        </div>
      ) : null}
      {question.type === "text" ? (
        <div class="q-locked-text">{(form.text[key] ?? "").trim() || "—"}</div>
      ) : (
        <div class="q-opts" role={question.type === "radio" ? "radiogroup" : "group"}>
          {(question.options ?? []).map((option) =>
            row(option.value, option.label, option.description, isOptionSelected(form, question, key, option.value)),
          )}
          {typed ? row(OTHER_SENTINEL, typed, t("hud.question.other"), true) : null}
        </div>
      )}
    </div>
  );
}
