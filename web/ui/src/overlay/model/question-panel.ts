/**
 * The question of the main agent in a panel of its own (`PickyMainQuestionPanelViewModel`, `PickyMainQuestionPanelPolicy`,
 * `PickyQuestionKeyPolicy`). What a form holds, sends and needs is the conversation's own policy (room/policy/question.ts).
 */
import type { PickyExtensionUiRequest } from "@src/protocol";
import { t } from "../../i18n";
import { escapeInlineMarkdown, localizedForDisplay } from "../../room/policy/presentation-copy";
import { allowsOther, formQuestionKey, isPrimaryEnabled, OTHER_SENTINEL, seedFormState, selectOption, usesSteps, type FormQuestion, type FormState } from "../../room/policy/question";

type VaultUse = Extract<NonNullable<PickyExtensionUiRequest["presentation"]>, { code: "vaultUseApproval" }>["params"];
const vaultUse = ({ presentation }: PickyExtensionUiRequest): VaultUse | undefined => (presentation?.code === "vaultUseApproval" ? presentation.params : undefined);

/** A command, and a Task that asks, have sentences of their own, which a phone does not have. */
function vaultCopy({ route, requesterKind, requesterLabel, requesterTask, target: rawTarget, item }: VaultUse): { title?: string; description?: string } {
  const [target, label, task] = [rawTarget, requesterLabel?.trim() ?? "", requesterTask?.trim() ?? ""].map(escapeInlineMarkdown) as [string, string, string];
  const isPickle = requesterKind === "pickle";
  if (route === "command") {
    const description = isPickle
      ? label === "" ? t("vault.approval.command.detail.pickleUnnamed", target) : t("vault.approval.command.detail.pickle", label, target)
      : task === "" ? t("vault.approval.command.detail.main", target) : t("vault.approval.command.detail.task", task, target);
    return { title: t("vault.approval.command.title", escapeInlineMarkdown(item)), description };
  }
  return (route ?? "http") === "http" && !isPickle && task !== "" ? { description: t("vault.approval.card.detail.task", task, target) } : {};
}

/** The request in the app's language. A Vault use asks one thing: for how long. Its shortest choice is picked to begin with. */
export function panelRequest(asked: PickyExtensionUiRequest): PickyExtensionUiRequest {
  // Its values are the daemon's: without them the daemon's English stands.
  if (asked.presentation && !(asked.presentation as { params?: unknown }).params) return asked;
  const request = localizedForDisplay(asked);
  const use = vaultUse(request);
  if (!use) return request;
  const [question] = request.questions ?? [];
  const options = question?.options?.length ? question.options : [{ value: "once", label: t("vault.approval.scope.once") }];
  return { ...request, ...vaultCopy(use), questions: [{ id: question?.id ?? "scope", type: "radio", options, allowOther: false, required: true, default: options[0]!.value }] };
}

export interface VaultApproval {
  allowTitle: string;
  /** "This time" alone is no choice. */
  showsChoice: boolean;
  /** When silence says no, in epoch milliseconds. Absent: it waits for as long as it takes. */
  deadline?: number;
}

export function vaultApproval(request: PickyExtensionUiRequest): VaultApproval | undefined {
  const use = vaultUse(request);
  if (!use) return undefined;
  const options = request.questions?.[0]?.options ?? [];
  return {
    allowTitle: t(use.route === "otpEnroll" ? "vault.approval.enroll.allow" : "vault.approval.allow"),
    showsChoice: options.length !== 1 || options[0]!.value !== "once",
    ...(use.timeoutSeconds !== undefined && use.timeoutSeconds > 0 ? { deadline: Date.parse(request.createdAt) + use.timeoutSeconds * 1_000 } : {}),
  };
}

/** Whole seconds, rounded up. */
export const secondsLeft = (deadline: number, now: number): number => Math.max(0, Math.ceil((deadline - now) / 1_000));

/**
 * A message closes the panel and is read as the answer, except where Picky itself asks for a permission: then it counts as "no",
 * and only the panel's buttons can allow.
 */
export const acceptsVoiceAnswer = ({ presentation }: PickyExtensionUiRequest): boolean => presentation === undefined;

export interface PanelState {
  /** As it is shown (`panelRequest`). */
  request: PickyExtensionUiRequest;
  form: FormState;
  step: number;
  /** The panel is away meanwhile, and comes back with everything in it when the answer was not taken. */
  isSending: boolean;
  /** Why the last answer was not taken. */
  error?: string;
}

export type PanelEvent =
  /** The question the panel is to show now; the same one again changes nothing. */
  | { type: "asked"; request: PickyExtensionUiRequest | null }
  | { type: "changed"; form: FormState }
  | { type: "picked"; number: number }
  | { type: "next" }
  | { type: "back" }
  /** An earlier step's chip. Later steps open with "next" only. */
  | { type: "jumped"; step: number }
  | { type: "sent" }
  | { type: "refused"; requestId: string; reason: string };

const questionsOf = ({ request }: PanelState): FormQuestion[] => request.questions ?? [];
export const isLastStep = (state: PanelState): boolean => state.step >= questionsOf(state).length - 1;
export const canGoOn = (state: PanelState): boolean => !state.isSending && isPrimaryEnabled(state.form, questionsOf(state), state.step);

/** Keys 1 to 9: an option, or "Type your own" right after the last one. */
function pick(form: FormState, question: FormQuestion | undefined, step: number, number: number): FormState {
  if (!question || question.type === "text") return form;
  const options = question.options ?? [];
  const value = options[number - 1]?.value ?? (number === options.length + 1 && allowsOther(question) ? OTHER_SENTINEL : undefined);
  return value === undefined ? form : selectOption(form, question, formQuestionKey(question, step), value);
}

export function reducePanel(state: PanelState | undefined, event: PanelEvent): PanelState | undefined {
  if (event.type === "asked") {
    if (!event.request) return undefined;
    if (state?.request.id === event.request.id) return state;
    const request = panelRequest(event.request);
    return { request, form: seedFormState(request.questions ?? []), step: 0, isSending: false };
  }
  if (!state) return undefined;
  if (event.type === "refused") return event.requestId === state.request.id && state.isSending ? { ...state, isSending: false, error: event.reason } : state;
  if (state.isSending) return state;
  switch (event.type) {
    case "changed": return { ...state, form: event.form };
    case "picked": return { ...state, form: pick(state.form, questionsOf(state)[state.step], state.step, event.number) };
    case "next": return usesSteps(questionsOf(state)) && !isLastStep(state) && canGoOn(state) ? { ...state, step: state.step + 1 } : state;
    case "back": return { ...state, step: Math.max(0, state.step - 1) };
    case "jumped": return event.step >= 0 && event.step < state.step ? { ...state, step: event.step } : state;
    case "sent": {
      const { error: _, ...rest } = state;
      return { ...rest, isSending: true };
    }
  }
}

export type PanelKey = { pick: number } | "goOn" | "skip";

/** `isEditing`: a text field has the keyboard, which then keeps every key but Escape. */
export function panelKey({ key, code, altKey, ctrlKey, metaKey, shiftKey, isComposing, keyCode }: Pick<KeyboardEvent, "key" | "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "isComposing" | "keyCode">, isEditing: boolean): PanelKey | undefined {
  // An input method that composes takes Escape and Return for itself.
  if (isComposing || keyCode === 229) return undefined;
  if (key === "Escape") return "skip";
  if (isEditing || altKey || ctrlKey || metaKey || shiftKey) return undefined;
  if (key === "Enter") return "goOn";
  const number = /^(?:Digit|Numpad)([1-9])$/.exec(code)?.[1];
  return number === undefined ? undefined : { pick: Number(number) };
}
