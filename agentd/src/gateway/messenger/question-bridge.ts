/**
 * A main-agent question asked in a messenger (docs/remote-messenger-plan.md, "질문 브리지").
 *
 * One `QuestionSession` per question. It renders the current step as text
 * plus buttons, and turns a button press or a message into the next step or
 * the final answer. The answer has the same shape the Mac and the web send
 * (`agentd/web/src/room/policy/question.ts`): `true` or the option for a
 * confirm or a select, the text for an input, `{ value: { <id>: ... } }` for
 * `askUserQuestion`, and `{ cancelled: true }` for Skip.
 *
 * Button data is `q<serial>:<step>:<action>[:<index>]`, well under the 64
 * bytes Telegram allows, and carries nothing but numbers.
 */
import type { PickyExtensionUiRequest } from "../../protocol.js";
import { messengerConfirmation } from "./confirmation-copy.js";
import { messengerCopy, type MessengerCopy, type MessengerLanguage } from "./copy.js";
import type { MessengerButton, MessengerOutbound } from "./types.js";

export const MAX_QUESTIONS = 20;
export const MAX_OPTIONS = 20;
const MAX_BUTTON_LABEL = 60;
/**
 * The longest a title, prompt, or step prompt is shown, and a description. Together with the heading and
 * instruction they stay under 3,500 characters, so a question fits one Telegram message (4,096) even after
 * Markdown becomes HTML.
 */
const MAX_QUESTION_LINE = 500;
const MAX_QUESTION_DESCRIPTION = 1_500;

export const CANCELLED_ANSWER = { cancelled: true } as const;

type FormQuestion = NonNullable<PickyExtensionUiRequest["questions"]>[number];

export type QuestionEffect =
  /** Draw the current step again (a checkbox toggled) or the next one. */
  | { kind: "render"; acknowledge?: string }
  /** Send this answer to the main agent. */
  | { kind: "answer"; value: unknown; summary: string; skipped: boolean }
  /** The input does not answer this step; say why and keep waiting. */
  | { kind: "reject"; notice: string }
  /** A button of a step or question that is no longer current. */
  | { kind: "stale" };

/** Whether this request can be answered in a messenger at all. */
export function isMessengerAnswerable(request: PickyExtensionUiRequest): boolean {
  // Picky draws these itself (Vault and Gmail approvals); the messenger shows the ones it has words for.
  if (request.presentation) return messengerConfirmation(request, "en") !== undefined;
  if (request.method === "confirm" || request.method === "input" || request.method === "editor") return true;
  if (request.method === "select") return fitsOptions(request.options?.length ?? 0);
  if (request.method !== "askUserQuestion") return false;
  const questions = request.questions ?? [];
  if (questions.length === 0 || questions.length > MAX_QUESTIONS) return false;
  return questions.every((question) => question.type === "text" || fitsOptions(question.options?.length ?? 0));
}

function fitsOptions(count: number): boolean {
  return count > 0 && count <= MAX_OPTIONS;
}

/** Whether the request is a question at all (and not a status line or a notice the agent shows). */
export function isQuestionRequest(request: PickyExtensionUiRequest): boolean {
  return ["confirm", "input", "editor", "select", "askUserQuestion"].includes(request.method);
}

function questionKey(question: FormQuestion, index: number): string {
  const trimmed = question.id?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : `q${index + 1}`;
}

function buttonLabel(label: string): string {
  return clip(label.replace(/\s+/g, " ").trim(), MAX_BUTTON_LABEL);
}

/** `text` cut to `max` characters, the last one an ellipsis when it was cut. */
function clip(text: string, max: number): string {
  const characters = [...text];
  return characters.length <= max ? text : `${characters.slice(0, max - 1).join("")}…`;
}

/** How a question looks here beyond the request itself (a confirmation Picky authored). */
export interface QuestionDisplay {
  /** The Skip button's label; `false` leaves the button out. Defaults to the copy's Skip. */
  skipLabel?: string | false;
  /** A line under the instruction. */
  note?: string;
  /** Sends the question as plain text, so nothing in it becomes a link or formatting (Picky's own confirmations). */
  plain?: boolean;
}

/** The session for `request` in `language`: Picky's own confirmations get their messenger wording first. */
export function questionSession(request: PickyExtensionUiRequest, serial: number, language: MessengerLanguage): QuestionSession {
  const copy = messengerCopy(language);
  const confirmation = request.presentation ? messengerConfirmation(request, language) : undefined;
  if (!confirmation) return new QuestionSession(request, serial, copy);
  return new QuestionSession(confirmation.request, serial, copy, {
    skipLabel: confirmation.skipLabel ?? false,
    ...(confirmation.note ? { note: confirmation.note } : {}),
    plain: true,
  });
}

export class QuestionSession {
  private step = 0;
  private readonly answers: Record<string, string | string[] | null> = {};
  private readonly checked = new Map<number, Set<number>>();
  private finished = false;

  constructor(
    readonly request: PickyExtensionUiRequest,
    readonly serial: number,
    private readonly copy: MessengerCopy,
    private readonly display: QuestionDisplay = {},
  ) {
    (request.questions ?? []).forEach((question, index) => {
      if (question.type !== "checkbox") return;
      const defaults = Array.isArray(question.default) ? question.default : [];
      const options = question.options ?? [];
      this.checked.set(index, new Set(options.flatMap((option, optionIndex) => (defaults.includes(option.value) ? [optionIndex] : []))));
    });
  }

  get requestId(): string {
    return this.request.id;
  }

  get isFinished(): boolean {
    return this.finished;
  }

  /** What the question asks, in one line, kept above the line that says how it ended. */
  get title(): string | undefined {
    const request = this.request;
    const questions = request.questions ?? [];
    const only = questions.length === 1 ? questions[0].prompt ?? questions[0].label : undefined;
    const title = (request.title ?? request.prompt ?? only)?.trim();
    return title ? clip(title, MAX_QUESTION_LINE) : undefined;
  }

  /**
   * What to say when a message cannot answer the current step: point to the Skip button only where the step has one
   * (a confirm's Yes and No, and Picky's Vault and Gmail confirmations, are answered with their own buttons).
   */
  get answerFirstNotice(): string {
    const hasSkip = this.request.method !== "confirm" && this.display.skipLabel === undefined;
    return hasSkip ? this.copy.answerQuestionFirst : this.copy.answerWithButtonsFirst;
  }

  /** The current step as a message. */
  render(): MessengerOutbound {
    return { text: this.lines().join("\n\n"), format: this.display.plain ? "plain" : "markdown", buttons: this.buttons() };
  }

  private currentFormQuestion(): FormQuestion | undefined {
    return this.request.method === "askUserQuestion" ? (this.request.questions ?? [])[this.step] : undefined;
  }

  private lines(): string[] {
    const request = this.request;
    const questions = request.questions ?? [];
    const stepped = request.method === "askUserQuestion" && questions.length > 1;
    const current = this.currentFormQuestion();
    const heading = this.heading(current);
    const lines = [`❓ ${this.copy.questionHeading}${stepped ? ` ${this.copy.questionStep(this.step + 1, questions.length)}` : ""}`];
    if (heading) lines.push(clip(heading, MAX_QUESTION_LINE));
    if (request.prompt && request.prompt !== heading) lines.push(clip(request.prompt, MAX_QUESTION_LINE));
    if (request.description && this.step === 0) lines.push(clip(request.description, MAX_QUESTION_DESCRIPTION));
    const stepPrompt = stepped ? current?.prompt ?? current?.label : undefined;
    if (stepPrompt && stepPrompt !== heading) lines.push(`**${clip(stepPrompt, MAX_QUESTION_LINE)}**`);
    const instruction = this.instruction(current);
    if (instruction) lines.push(instruction);
    if (this.display.note) lines.push(this.display.note);
    return lines;
  }

  private heading(current: FormQuestion | undefined): string | undefined {
    return this.request.title ?? current?.prompt ?? current?.label ?? this.request.prompt;
  }

  private instruction(current: FormQuestion | undefined): string | undefined {
    const method = this.request.method;
    if (method === "select") return this.copy.questionPick;
    if (method === "input" || method === "editor") return this.copy.questionTypeAnswer;
    if (!current) return undefined;
    if (current.type === "text") return this.copy.questionTypeAnswer;
    if (current.type === "checkbox") return this.copy.questionPickMany;
    return current.allowOther === false ? this.copy.questionPick : this.copy.questionPickOrType;
  }

  private buttonData(action: string, index?: number): string {
    return `q${this.serial}:${this.step}:${action}${index === undefined ? "" : `:${index}`}`;
  }

  private buttons(): MessengerButton[][] {
    const method = this.request.method;
    const skipLabel = this.display.skipLabel ?? this.copy.questionSkip;
    const skip = skipLabel === false ? [] : [{ label: skipLabel, data: this.buttonData("x") }];
    if (method === "confirm") return [[{ label: this.copy.questionYes, data: this.buttonData("y") }, { label: this.copy.questionNo, data: this.buttonData("x") }]];
    const skipRow = skip.length > 0 ? [skip] : [];
    if (method === "select") return [...(this.request.options ?? []).map((option, index) => [{ label: buttonLabel(option), data: this.buttonData("o", index) }]), ...skipRow];
    const current = this.currentFormQuestion();
    if (!current || current.type === "text") return skipRow;
    const options = current.options ?? [];
    if (current.type === "radio") return [...options.map((option, index) => [{ label: buttonLabel(option.label), data: this.buttonData("o", index) }]), ...skipRow];
    const checked = this.checked.get(this.step) ?? new Set<number>();
    return [
      ...options.map((option, index) => [{ label: buttonLabel(`${checked.has(index) ? "☑" : "☐"} ${option.label}`), data: this.buttonData("o", index) }]),
      [{ label: this.copy.questionSubmit, data: this.buttonData("s") }],
      ...skipRow,
    ];
  }

  /** A button was pressed. `data` is whatever the platform handed back; anything malformed is stale. */
  press(data: string): QuestionEffect {
    if (this.finished) return { kind: "stale" };
    const match = /^q(\d+):(\d+):([oysx])(?::(\d+))?$/.exec(data);
    if (!match || Number(match[1]) !== this.serial || Number(match[2]) !== this.step) return { kind: "stale" };
    const action = match[3];
    const index = match[4] === undefined ? undefined : Number(match[4]);
    if (action === "x") {
      if (this.display.skipLabel === false) return { kind: "stale" };
      // A named "no" (a confirmation's "Don't allow") reads as that answer, not as a skip.
      if (this.display.skipLabel !== undefined) return this.finish(CANCELLED_ANSWER, this.display.skipLabel);
      return this.finish(CANCELLED_ANSWER, this.copy.questionSkipped, true);
    }
    const method = this.request.method;
    if (method === "confirm") return action === "y" ? this.finish(true, this.copy.questionYes) : { kind: "stale" };
    if (method === "select") {
      const option = index === undefined ? undefined : this.request.options?.[index];
      return action === "o" && option !== undefined ? this.finish(option, option) : { kind: "stale" };
    }
    if (method === "askUserQuestion") return this.pressForm(action, index);
    return { kind: "stale" };
  }

  /** The current step takes a typed answer, so a message (even one starting with `/`) answers it. */
  acceptsText(): boolean {
    if (this.finished) return false;
    const method = this.request.method;
    if (method === "input" || method === "editor") return true;
    const current = this.currentFormQuestion();
    return current !== undefined && (current.type === "text" || (current.type === "radio" && current.allowOther !== false));
  }

  /** A plain message arrived while this question is open. */
  text(input: string): QuestionEffect {
    if (this.finished) return { kind: "stale" };
    const answer = input.trim();
    const request = this.request;
    if (request.method === "input" || request.method === "editor") return this.finish(answer, answer);
    if (request.method !== "askUserQuestion") return { kind: "reject", notice: this.answerFirstNotice };
    const current = (request.questions ?? [])[this.step];
    if (!current) return { kind: "stale" };
    const typed = current.type === "text" || (current.type === "radio" && current.allowOther !== false);
    if (!typed) return { kind: "reject", notice: this.answerFirstNotice };
    this.answers[questionKey(current, this.step)] = answer;
    return this.advance();
  }

  private pressForm(action: string, index: number | undefined): QuestionEffect {
    const current = this.currentFormQuestion();
    if (!current) return { kind: "stale" };
    const options = current.options ?? [];
    const picked = action === "o" && index !== undefined && options[index] !== undefined;
    if (current.type === "radio" && picked) {
      this.answers[questionKey(current, this.step)] = options[index as number].value;
      return this.advance();
    }
    if (current.type !== "checkbox") return { kind: "stale" };
    if (picked) return this.toggle(index as number);
    if (action === "s") return this.submitChecked(current);
    return { kind: "stale" };
  }

  private toggle(index: number): QuestionEffect {
    const checked = this.checked.get(this.step) ?? new Set<number>();
    if (checked.has(index)) checked.delete(index);
    else checked.add(index);
    this.checked.set(this.step, checked);
    return { kind: "render" };
  }

  private submitChecked(current: FormQuestion): QuestionEffect {
    const options = current.options ?? [];
    const checked = [...(this.checked.get(this.step) ?? new Set<number>())].sort((left, right) => left - right);
    if (checked.length === 0 && (current.required ?? true)) return { kind: "reject", notice: this.copy.questionRequired };
    this.answers[questionKey(current, this.step)] = checked.map((optionIndex) => options[optionIndex].value);
    return this.advance();
  }

  private advance(): QuestionEffect {
    const questions = this.request.questions ?? [];
    if (this.step < questions.length - 1) {
      this.step += 1;
      return { kind: "render" };
    }
    const value: Record<string, string | string[] | null> = {};
    questions.forEach((question, index) => {
      const key = questionKey(question, index);
      value[key] = this.answers[key] ?? (question.type === "checkbox" ? [] : null);
    });
    return this.finish({ value }, this.summary(questions));
  }

  private summary(questions: FormQuestion[]): string {
    return questions.map((question, index) => {
      const answer = this.answers[questionKey(question, index)];
      const label = (value: string) => question.options?.find((option) => option.value === value)?.label ?? value;
      if (Array.isArray(answer)) return answer.map(label).join(", ");
      return answer ? label(answer) : "";
    }).filter((part) => part.length > 0).join(" · ");
  }

  private finish(value: unknown, summary: string, skipped = false): QuestionEffect {
    this.finished = true;
    return { kind: "answer", value, summary, skipped };
  }

  /** The send failed: let the person press or type again. */
  reopen(): void {
    this.finished = false;
  }
}
