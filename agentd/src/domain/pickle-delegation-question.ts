/**
 * The form `pickle_delegation` action `ask` opens ("Hand this to a Pickle?"). The same decision is
 * also a card in the main conversation, so a client that draws the card can recognize this form by
 * its question id, which carries the decision id, and leave it out instead of asking twice.
 */

const QUESTION_ID_PREFIX = "pickleDelegation:";

export type DelegationChoice = "pickle" | "task";

/** The id of the form's only question; the answer comes back under this key. */
export function delegationQuestionId(decisionId: string): string {
  return `${QUESTION_ID_PREFIX}${decisionId}`;
}

/** The decision a pending request asks about, or undefined when it is not the delegation form. */
export function delegationDecisionIdOf(request: { method: string; questions?: readonly { id?: string }[] } | undefined): string | undefined {
  if (request?.method !== "askUserQuestion" || request.questions?.length !== 1) return undefined;
  const id = request.questions[0]?.id;
  if (!id?.startsWith(QUESTION_ID_PREFIX)) return undefined;
  const decisionId = id.slice(QUESTION_ID_PREFIX.length);
  return decisionId.length > 0 ? decisionId : undefined;
}

/**
 * The answer choices are fixed product copy, not model wording: "Task" is an internal term users do
 * not know, so the choices are handing the work to a Pickle or not. Picky's UI is Korean or English;
 * Hangul in the question or title selects Korean.
 */
export function delegationChoiceLabels(params: { title?: string; question?: string }): { question: string; pickle: string; task: string } {
  const korean = /[\u3131-\u318e\uac00-\ud7a3]/.test(`${params.question ?? ""}${params.title ?? ""}`);
  return korean
    ? { question: "피클로 맡길까요?", pickle: "피클로 맡기기", task: "맡기지 않기" }
    : { question: "Hand this to a Pickle?", pickle: "Hand to Pickle", task: "Don't hand off" };
}

export function delegationQuestion(decisionId: string, params: { title?: string; question?: string; instructions?: string }): Record<string, unknown> {
  const labels = delegationChoiceLabels(params);
  return {
    title: params.title,
    ...(params.question ? {} : { description: params.instructions }),
    questions: [{
      id: delegationQuestionId(decisionId),
      type: "radio",
      prompt: params.question?.trim() || labels.question,
      options: [
        { value: "pickle", label: labels.pickle },
        { value: "task", label: labels.task },
      ],
      allowOther: false,
      required: true,
    }],
  };
}

/** The choice in a form answer for this decision, or undefined when the form was closed. */
export function delegationChoiceFrom(answer: unknown, decisionId: string): DelegationChoice | undefined {
  const value = answer && typeof answer === "object" && !Array.isArray(answer) ? (answer as Record<string, unknown>)[delegationQuestionId(decisionId)] : undefined;
  const picked = Array.isArray(value) ? value[0] : value;
  return picked === "pickle" || picked === "task" ? picked : undefined;
}
