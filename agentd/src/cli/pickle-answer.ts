import type { PickyExtensionUiRequest } from "../protocol.js";

/**
 * `picky pickle-answer`: turning what the caller typed into the answer a Pickle's pending question takes, in the shapes the app sends
 * (`application/extension-ui-request-mapper.ts`, `normalizeAnswer` in `runtime/pi-sdk-runtime-helpers.ts`, and
 * `PickyAskUserQuestionForm.swift` for which questions must be answered).
 */

/** The answer does not fit the question. The message ends with the question and its options, so the caller can try again. */
export class AnswerInputError extends Error {}

export interface AnswerInput {
  /** Positional answers. */
  answers: readonly string[];
  /** `--question <key>=<value>`, in order; a key may repeat (a checkbox). */
  questions: readonly string[];
  cancel: boolean;
}

export interface BuiltAnswer {
  /** What `answerExtensionUi` sends as `value`. */
  value: unknown;
  /** What was answered, with option labels, for the success line. */
  display: string;
}

type Question = NonNullable<PickyExtensionUiRequest["questions"]>[number];
type QuestionOption = NonNullable<Question["options"]>[number];
type AskValue = string | string[] | null;

const ANSWERABLE_METHODS = new Set(["confirm", "select", "input", "editor", "askUserQuestion"]);
const YES = new Set(["yes", "y", "true", "allow", "ok"]);
const NO = new Set(["no", "n", "false", "deny"]);

/** A question's key in the answer: its `id` trimmed, or `q<position>` (1-based) when it has none. */
export function questionKey(question: Pick<Question, "id">, index: number): string {
  const id = question.id?.trim();
  return id ? id : `q${index + 1}`;
}

export function isAnswerable(request: Pick<PickyExtensionUiRequest, "method">): boolean {
  return ANSWERABLE_METHODS.has(request.method);
}

export function buildAnswerValue(request: PickyExtensionUiRequest, input: AnswerInput): BuiltAnswer {
  if (input.cancel) {
    if (input.answers.length > 0 || input.questions.length > 0) throw inputError(request, "--cancel takes no answer");
    return { value: { cancelled: true }, display: "cancelled" };
  }
  if (!isAnswerable(request)) throw inputError(request, `A ${request.method} request takes no answer`);
  if (request.method !== "askUserQuestion" && input.questions.length > 0) throw inputError(request, "--question is only for a form of several questions");
  const joined = input.answers.join(" ").trim();
  if (request.method === "confirm") return confirmAnswer(request, joined);
  if (request.method === "select") {
    const options = request.options ?? [];
    const chosen = matchChoice(joined, options.map((option) => ({ value: option, label: option })));
    if (!chosen) throw inputError(request, joined ? `"${joined}" is not one of the options` : "Give one of the options");
    return { value: chosen.value, display: chosen.label };
  }
  if (request.method === "input" || request.method === "editor") {
    if (!joined) throw inputError(request, "The answer is empty");
    return { value: joined, display: joined };
  }
  return buildFormAnswer(request, input);
}

function confirmAnswer(request: PickyExtensionUiRequest, joined: string): BuiltAnswer {
  const word = joined.toLowerCase();
  if (YES.has(word)) return { value: { confirmed: true }, display: "yes" };
  if (NO.has(word)) return { value: { confirmed: false }, display: "no" };
  throw inputError(request, joined ? `"${joined}" is not yes or no` : "Give yes or no");
}

function buildFormAnswer(request: PickyExtensionUiRequest, input: AnswerInput): BuiltAnswer {
  const questions = request.questions ?? [];
  if (questions.length === 0) throw inputError(request, "The form has no questions");
  const keys = questions.map(questionKey);
  const given = new Map<string, string[]>();
  // Positional: one question answered without --question.
  const positional = questions.length === 1 && input.questions.length === 0;
  if (positional) {
    if (input.answers.length > 0) given.set(keys[0]!, [...input.answers]);
  } else {
    if (input.answers.length > 0) throw inputError(request, "This form has several questions: answer each with --question <key>=<value>");
    for (const raw of input.questions) {
      const separator = raw.indexOf("=");
      if (separator <= 0) throw inputError(request, `--question takes <key>=<value>, not "${raw}"`);
      const key = raw.slice(0, separator).trim();
      if (!keys.includes(key)) throw inputError(request, `The form has no question "${key}"`);
      given.set(key, [...(given.get(key) ?? []), raw.slice(separator + 1)]);
    }
  }
  const value: Record<string, AskValue> = {};
  const display: string[] = [];
  questions.forEach((question, index) => {
    const key = keys[index]!;
    const answers = given.get(key) ?? [];
    const { answer, shown } = answerQuestion(request, question, key, answers, positional);
    if (question.required !== false && !isSatisfied(answer)) throw inputError(request, `Question "${key}" needs an answer`);
    value[key] = answer;
    if (shown) display.push(questions.length === 1 ? shown : `${key}=${shown}`);
  });
  return { value: { value }, display: display.join("; ") || "(no answer)" };
}

function answerQuestion(request: PickyExtensionUiRequest, question: Question, key: string, answers: string[], positional: boolean): { answer: AskValue; shown: string } {
  const options = question.options ?? [];
  const allowOther = question.allowOther !== false;
  switch (question.type) {
    case "radio": {
      // Positional words of a single question are one answer, as a quoted one would be.
      const text = (positional ? [answers.join(" ")] : answers).filter((answer) => answer.trim());
      if (text.length === 0) return { answer: null, shown: "" };
      if (text.length > 1) throw inputError(request, `Question "${key}" takes one choice`);
      const chosen = matchChoice(text[0]!, options);
      if (chosen) return { answer: chosen.value, shown: chosen.label };
      if (allowOther) return { answer: text[0]!.trim(), shown: text[0]!.trim() };
      throw inputError(request, `"${text[0]}" is not one of the options of "${key}"`);
    }
    case "checkbox": {
      const words = answers.filter((answer) => answer.trim());
      // Positional words split by the shell are first read as one unquoted label ("Run tests").
      const whole = positional && words.length > 1 ? matchChoice(words.join(" "), options) : undefined;
      const matched = (whole ? [whole] : words.map((answer) => {
        const option = matchChoice(answer, options);
        if (option) return option;
        if (allowOther) return { value: answer.trim(), label: answer.trim(), other: true };
        throw inputError(request, `"${answer}" is not one of the options of "${key}"`);
      })) as Array<QuestionOption & { other?: boolean }>;
      // The app's selection is a set: a choice given twice is sent once, where it was first given.
      const chosen = matched.filter((option, index) => matched.findIndex((other) => other.value === option.value) === index);
      // The app has one "Other" field, so two values that match no option are almost always a label the shell split.
      if (chosen.filter((option) => option.other).length > 1) {
        throw inputError(request, `Question "${key}" takes at most one answer that is not an option; quote a label that has spaces`);
      }
      return { answer: chosen.map((option) => option.value), shown: chosen.map((option) => option.label).join(", ") };
    }
    case "text": {
      const text = answers.join(" ").trim();
      return { answer: text, shown: text };
    }
  }
}

function isSatisfied(answer: AskValue): boolean {
  if (answer === null) return false;
  if (Array.isArray(answer)) return answer.length > 0;
  return answer.trim().length > 0;
}

/** An option by its value or label ignoring case, or by its 1-based number. */
function matchChoice(raw: string, options: readonly QuestionOption[]): QuestionOption | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  const lower = text.toLowerCase();
  const named = options.find((option) => option.value.toLowerCase() === lower) ?? options.find((option) => option.label.toLowerCase() === lower);
  if (named) return named;
  if (/^\d+$/.test(text)) return options[Number(text) - 1];
  return undefined;
}

function inputError(request: PickyExtensionUiRequest, reason: string): AnswerInputError {
  return new AnswerInputError([`${reason}.`, "", ...describeQuestion(request)].join("\n"));
}

/** The question as the caller needs it to answer: its words, and the options with their numbers. */
export function describeQuestion(request: PickyExtensionUiRequest): string[] {
  const lines = [`Question ${request.id} (${request.method})${request.title ? `: ${request.title}` : ""}`];
  if (request.prompt && request.prompt !== request.title) lines.push(request.prompt);
  if (request.description) lines.push(request.description);
  if (request.method === "confirm") lines.push("Answer yes or no.");
  if (request.method === "select") (request.options ?? []).forEach((option, index) => lines.push(`  ${index + 1}) ${option}`));
  (request.questions ?? []).forEach((question, index) => {
    const kind = `${question.type}${question.required === false ? ", optional" : ""}`;
    lines.push(`  ${questionKey(question, index)} (${kind}): ${question.prompt ?? question.label ?? ""}`.trimEnd());
    (question.options ?? []).forEach((option, number) => {
      const value = option.value !== option.label ? ` [${option.value}]` : "";
      lines.push(`    ${number + 1}) ${option.label}${value}${option.description ? ` - ${option.description}` : ""}`);
    });
  });
  return lines;
}

/** How to answer it with the CLI, for `pickle-show`. `--request` pins the command to this question. */
export function answerHint(sessionId: string, request: PickyExtensionUiRequest): string {
  if (request.presentation) return "Answer it in Picky (the Pickle's card or the phone); the CLI does not answer this approval.";
  const command = `picky pickle-answer ${sessionId} --request ${request.id}`;
  if (request.method === "askUserQuestion" && (request.questions ?? []).length > 1) {
    const keys = (request.questions ?? []).map((question, index) => `-q ${questionKey(question, index)}=<value>`).join(" ");
    return `Answer: ${command} ${keys}`;
  }
  const answer = request.method === "confirm" ? "yes|no" : request.method === "select" ? "<option or number>" : "<answer>";
  return `Answer: ${command} ${answer}   (or --cancel)`;
}
