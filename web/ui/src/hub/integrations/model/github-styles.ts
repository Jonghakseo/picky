/** Response styles: a row of the list, and what makes a draft acceptable (`PickyGithubStyleDraft`, `PickyHubGithubStyleDialogGate`). */
import type { GithubErrorCode, GithubResponseStylesUpdatedEvent } from "@src/host/github/protocol";
import { t } from "../../../i18n";
import type { Failure } from "../../plugins/shared/result";

export type ResponseStyle = GithubResponseStylesUpdatedEvent["styles"][number];
export interface StyleSave {
  /** Absent for a new one. */
  id?: string;
  name: string;
  instruction: string;
  makeDefault: boolean;
}
export interface StyleDraft {
  name: string;
  instruction: string;
  isDefault: boolean;
}

/** In UTF-16 units, as the Host counts. */
export const STYLE_LIMITS = { name: 40, instruction: 2_000 } as const;
export const oneLine = (text: string): string => text.replace(/\s*\n\s*/g, " ").trim();

export type StyleProblem = "emptyName" | "nameTooLong" | "nameTaken" | "emptyInstruction" | "instructionTooLong";
export function styleProblems({ name, instruction }: Pick<StyleDraft, "name" | "instruction">, otherNames: readonly string[]): StyleProblem[] {
  const [cleanName, cleanText] = [name.trim(), instruction.trim()];
  const isTaken = otherNames.some((other) => other.trim().toLowerCase() === cleanName.toLowerCase());
  const nameProblem: StyleProblem | false = cleanName === "" ? "emptyName" : cleanName.length > STYLE_LIMITS.name ? "nameTooLong" : isTaken && "nameTaken";
  const textProblem: StyleProblem | false = cleanText === "" ? "emptyInstruction" : cleanText.length > STYLE_LIMITS.instruction && "instructionTooLong";
  return [nameProblem, textProblem].filter((problem): problem is StyleProblem => problem !== false);
}
export const problemText = (problem: StyleProblem): string => ({
  emptyName: t("hub.github.styles.problem.emptyName"), nameTooLong: t("hub.github.styles.problem.nameTooLong"), nameTaken: t("hub.github.styles.problem.nameTaken"), emptyInstruction: t("hub.github.styles.problem.emptyInstruction"), instructionTooLong: t("hub.github.styles.problem.instructionTooLong"),
})[problem];
/** An empty field is called out only once the user has been in it. */
export const isShown = (problem: StyleProblem, touched: { name: boolean; instruction: boolean }): boolean => (problem === "emptyName" ? touched.name : problem === "emptyInstruction" ? touched.instruction : true);

export function styleFailureText(failure: Failure<GithubErrorCode>): string {
  const code = failure.kind === "rejected" ? failure.code : undefined;
  if (code === "githubStyleNameTaken") return t("hub.github.styles.problem.nameTaken");
  return code === "githubStyleNotFound" ? t("hub.github.styles.failure.notFound") : t("hub.github.styles.failure.other");
}

export const isDirty = (draft: StyleDraft, saved: StyleDraft): boolean => draft.name !== saved.name || draft.instruction !== saved.instruction || draft.isDefault !== saved.isDefault;

/** What the editor asks in the place of its buttons. */
export type Question = "delete" | "discard" | undefined;
/** Someone wants to close the editor. A question that is open is folded first, a request on its way is waited for, and unsaved text is asked about once. */
export function closing({ question, isBusy, isUnsaved }: { question: Question; isBusy: boolean; isUnsaved: boolean }): { closes: boolean; question: Question } {
  if (isBusy) return { closes: false, question };
  if (question) return { closes: false, question: undefined };
  return isUnsaved ? { closes: false, question: "discard" } : { closes: true, question: undefined };
}

/** What follows for the pull requests that chose it, and for the default. */
export const deletionText = (style: ResponseStyle | undefined, styles: readonly ResponseStyle[]): string => (style?.isDefault ? t("hub.github.styles.delete.detail.default", styles.find(({ id }) => id === "ask")?.name ?? "") : t("hub.github.styles.delete.detail"));
