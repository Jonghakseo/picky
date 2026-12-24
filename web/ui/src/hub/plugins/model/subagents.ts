/** The subagent feature: its switch, and the roles a Pickle hands work to (`PickyHubSubagentsViewModel`, `PickySubagentRolePresentation`). */
import type { EventEnvelope } from "@src/protocol";
import { signal, type ReadonlySignal } from "@preact/signals";
import { hubTokens } from "../../../desktop/tokens/hub";
import { currentLocale, t } from "../../../i18n";
import { failureText, settled, type Failure, type Result } from "../shared/result";

export type SubagentsState = NonNullable<Extract<EventEnvelope, { type: "subagentsResult" }>["state"]>;
export type SubagentRole = SubagentsState["roles"][number];
export type DeletedRole = SubagentsState["deletedBuiltins"][number];
export type Tier = SubagentRole["tier"];
/** The daemon's `errorCode` (agentd/src/domain/subagent-roles.ts). */
export type RoleErrorCode = "invalid_name" | "name_taken" | "builtin_name" | "missing_description" | "missing_prompt" | "too_long" | "not_found" | "not_builtin";
type RolesResult = Result<SubagentsState, RoleErrorCode>;

export interface RoleSave {
  name: string;
  /** The name before a rename. */
  originalName?: string;
  /** Absent for a built-in role, whose name and description are Picky's. */
  description?: string;
  tier: Tier;
  prompt: string;
}

export interface SubagentsPort {
  load(): Promise<RolesResult>;
  setEnabled(isOn: boolean): Promise<RolesResult>;
  save(role: RoleSave): Promise<RolesResult>;
  remove(name: string): Promise<RolesResult>;
  restore(name: string): Promise<RolesResult>;
}

export const TIERS: readonly Tier[] = ["fast", "balanced", "powerful"];
export const tierTitle = (tier: Tier): string => ({ fast: t("hub.tasks.tier.fast"), balanced: t("hub.tasks.tier.balanced"), powerful: t("hub.tasks.tier.powerful") })[tier];

export interface RoleDraft {
  name: string;
  description: string;
  tier: Tier;
  prompt: string;
}
export const BLANK_ROLE: RoleDraft = { name: "", description: "", tier: "balanced", prompt: "" };
const isFilled = (text: string): boolean => text.trim() !== "";

/** An open role saves only what was changed; a new one needs all three texts. */
export function canSubmit(draft: RoleDraft, role: SubagentRole | undefined): boolean {
  if (!role) return [draft.name, draft.description, draft.prompt].every(isFilled);
  if (role.builtin) return isFilled(draft.prompt) && draft.prompt !== role.prompt;
  return [draft.name, draft.description, draft.prompt].every(isFilled) && (draft.name !== role.name || draft.description !== role.description || draft.prompt !== role.prompt);
}
/** The level of an existing role is the row's, not the editor's. */
export const roleSave = (draft: RoleDraft, role: SubagentRole | undefined): RoleSave => ({
  name: draft.name, prompt: draft.prompt, tier: role?.tier ?? draft.tier, ...(role?.builtin ? {} : { description: draft.description }), ...(role && !role.builtin ? { originalName: role.name } : {}),
});

export interface RoleProblem {
  field: "name" | "description" | "prompt" | "general";
  message: string;
}
type Action = "save" | "delete" | "restore" | "toggle";
const { descriptionLimit, promptLimit } = hubTokens.subagentRoleProblem;
const decimal = (count: number): string => new Intl.NumberFormat(currentLocale()).format(count);

export function roleProblem(failure: Failure<RoleErrorCode>, action: Action, description?: string): RoleProblem {
  if (failure.kind === "timedOut" || failure.kind === "disconnected") return { field: "general", message: failureText(failure) };
  switch (failure.kind === "rejected" ? failure.code : undefined) {
    case "invalid_name": return { field: "name", message: t("hub.subagents.error.invalidName") };
    case "name_taken": return { field: "name", message: t("hub.subagents.error.nameTaken") };
    case "builtin_name": return { field: "name", message: t("hub.subagents.error.builtinName") };
    case "missing_description": return { field: "description", message: t("hub.subagents.error.missingDescription") };
    case "missing_prompt": return { field: "prompt", message: t("hub.subagents.error.missingPrompt") };
    // The daemon does not say which text was too long.
    case "too_long": return description !== undefined && description.length > descriptionLimit
      ? { field: "description", message: t("hub.subagents.error.descriptionTooLong", decimal(descriptionLimit)) } : { field: "prompt", message: t("hub.subagents.error.promptTooLong", decimal(promptLimit)) };
    case "not_found": return { field: "general", message: t("hub.subagents.error.notFound") };
    default: return { field: "general", message: { save: t("hub.subagents.error.save"), delete: t("hub.subagents.error.delete"), restore: t("hub.subagents.error.restore"), toggle: t("hub.subagents.error.toggle") }[action] };
  }
}

const BUILTIN_SUMMARY: Readonly<Record<string, string>> = {
  worker: "hub.subagents.role.worker.summary", reviewer: "hub.subagents.role.reviewer.summary", verifier: "hub.subagents.role.verifier.summary", challenger: "hub.subagents.role.challenger.summary", searcher: "hub.subagents.role.searcher.summary",
};
/** The daemon describes a built-in role in English; Picky has its own words for the ones it knows. */
const builtinSummary = ({ name, description }: { name: string; description: string }): string => (BUILTIN_SUMMARY[name] ? t(BUILTIN_SUMMARY[name]) : description);
export const roleSummary = (role: SubagentRole): string => (role.builtin ? builtinSummary(role) : role.description);
export const deletedSummary = (role: DeletedRole): string => (role.usedBySkills.length > 0 ? t("hub.subagents.role.usedBy", role.usedBySkills.join(", ")) : builtinSummary(role));

export function deleteDetail({ builtin, usedBySkills }: SubagentRole): string {
  if (!builtin) return t("hub.subagents.delete.detail.custom");
  return [usedBySkills.length > 0 && t("hub.subagents.delete.detail.skills", usedBySkills.join(", ")), t("hub.subagents.delete.detail.builtin")].filter(Boolean).join(" ");
}

export const NEW_ROLE = "+new";
export interface SubagentsView {
  state?: SubagentsState;
  isToggling: boolean;
  toggleProblem?: string;
  /** Rows with a request on its way, by role name or `NEW_ROLE`. */
  busy: readonly string[];
  problems: Readonly<Record<string, RoleProblem>>;
}

export interface SubagentsModel {
  view: ReadonlySignal<SubagentsView>;
  load(): Promise<void>;
  setEnabled(isOn: boolean): Promise<void>;
  /** True when it was stored; a refusal is in `problems[key]`. */
  save(role: RoleSave, key: string): Promise<boolean>;
  remove(role: SubagentRole): Promise<boolean>;
  restore(name: string): Promise<boolean>;
  clearProblem(key: string): void;
}

/** Every answer carries the whole state, which takes the place of what is shown. */
export function createSubagents(port: SubagentsPort, onSwitched: () => void): SubagentsModel {
  const view = signal<SubagentsView>({ isToggling: false, busy: [], problems: {} });
  const set = (part: Partial<SubagentsView>): void => { view.value = { ...view.peek(), ...part }; };
  const clearProblem = (key: string): void => {
    const { [key]: _, ...problems } = view.peek().problems;
    set({ problems });
  };
  const run = async (key: string, action: Action, request: () => Promise<RolesResult>, description?: string): Promise<boolean> => {
    if (view.peek().busy.includes(key)) return false;
    clearProblem(key);
    set({ busy: [...view.peek().busy, key] });
    const result = await settled(request());
    set({ busy: view.peek().busy.filter((other) => other !== key) });
    if (result.ok) set({ state: result.value });
    else set({ problems: { ...view.peek().problems, [key]: roleProblem(result.failure, action, description) } });
    return result.ok;
  };
  return {
    view, clearProblem,
    async load() {
      const result = await settled(port.load());
      if (result.ok) set({ state: result.value });
    },
    async setEnabled(isOn) {
      const { isToggling, state } = view.peek();
      if (isToggling || state?.enabled === isOn) return;
      set({ isToggling: true, toggleProblem: undefined });
      const result = await settled(port.setEnabled(isOn));
      set({ isToggling: false, ...(result.ok ? { state: result.value } : { toggleProblem: roleProblem(result.failure, "toggle").message }) });
      if (result.ok) onSwitched();
    },
    save: (role, key) => run(key, "save", () => port.save(role), role.description),
    remove: ({ name }) => run(name, "delete", () => port.remove(name)),
    restore: (name) => run(name, "restore", () => port.restore(name)),
  };
}
