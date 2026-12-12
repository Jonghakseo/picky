/**
 * Subagent roles: who a Pickle can hand part of its work to. Picky owns them (Hub > Plugins > Subagents) instead of the
 * `~/.pi/agent/agents/*.md` files the Pi extension reads. A role is a name, one sentence on what it is for, a prompt, and
 * a tier. The tier is the same three levels the main agent's Tasks use, so a role names no model: the tier's model and
 * thinking level come from Settings > Models > Task models.
 *
 * Built-in roles ship with Picky. The user can edit one, delete it, and bring it back; the store keeps only what differs
 * from the shipped role, so a later release's improved prompt reaches everyone who did not edit it.
 *
 * Decisions, the comparison with the Pi extension, and known limits: docs/subagent-roles.md.
 */
import type { ModelSelection, TaskTier } from "./task-record.js";

export const SUBAGENT_TIERS: readonly TaskTier[] = ["fast", "balanced", "powerful"];

/** A role as Picky ships it. */
export interface BuiltinSubagentRole {
  name: string;
  /** English, read by the delegating model when it chooses a role. */
  description: string;
  tier: TaskTier;
  prompt: string;
  /** Tools the role may use. Kept from the shipped definition and not shown in the Hub. */
  tools?: string[];
}

/** What the user changed on a built-in role. An absent field keeps the shipped value. */
export interface BuiltinRoleOverride {
  tier?: TaskTier;
  prompt?: string;
}

/** A role the user wrote. It has every tool. */
export interface CustomSubagentRole {
  name: string;
  description: string;
  tier: TaskTier;
  prompt: string;
}

/** What the store file holds. */
export interface SubagentRolesState {
  /** Off: Pickles get no subagent tool. */
  enabled: boolean;
  overrides: Record<string, BuiltinRoleOverride>;
  deletedBuiltins: string[];
  custom: CustomSubagentRole[];
}

export const DEFAULT_SUBAGENT_ROLES_STATE: SubagentRolesState = { enabled: true, overrides: {}, deletedBuiltins: [], custom: [] };

/** Tiers of the roles Picky ships. A shipped definition without an entry here is not a Picky role. */
export const BUILTIN_ROLE_TIERS: Readonly<Record<string, TaskTier>> = {
  worker: "balanced",
  reviewer: "powerful",
  verifier: "powerful",
  challenger: "powerful",
  searcher: "fast",
};

/** Order the Hub lists built-in roles in. */
export const BUILTIN_ROLE_NAMES: readonly string[] = ["worker", "reviewer", "verifier", "challenger", "searcher"];

/** The skills installed with subagents, and the roles each one delegates to. */
export const SUBAGENT_SKILL_ROLES: Readonly<Record<string, readonly string[]>> = {
  "self-healing": ["verifier", "reviewer", "challenger", "worker"],
  "stress-interview": ["verifier", "reviewer", "challenger"],
  "dynamic-workflow": ["searcher", "worker", "verifier", "reviewer", "challenger"],
};

export function skillsUsingRole(name: string): string[] {
  return Object.entries(SUBAGENT_SKILL_ROLES).filter(([, roles]) => roles.includes(name)).map(([skill]) => skill);
}

/** One role as a client shows it. */
export interface SubagentRoleView {
  name: string;
  description: string;
  tier: TaskTier;
  prompt: string;
  builtin: boolean;
  /** A built-in role whose tier or prompt differs from the shipped one. */
  modified: boolean;
  usedBySkills: string[];
}

export interface DeletedBuiltinRoleView {
  name: string;
  description: string;
  usedBySkills: string[];
}

export interface SubagentsView {
  enabled: boolean;
  roles: SubagentRoleView[];
  deletedBuiltins: DeletedBuiltinRoleView[];
}

export const SUBAGENT_ROLE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const SUBAGENT_ROLE_DESCRIPTION_MAX = 300;
export const SUBAGENT_ROLE_PROMPT_MAX = 60_000;

export class SubagentRoleError extends Error {
  constructor(
    readonly code: "invalid_name" | "name_taken" | "missing_description" | "missing_prompt" | "too_long" | "not_found" | "builtin_name" | "not_builtin",
    message: string,
  ) {
    super(message);
  }
}

export const isSubagentTier = (value: unknown): value is TaskTier => typeof value === "string" && SUBAGENT_TIERS.includes(value as TaskTier);

export function subagentsView(state: SubagentRolesState, builtins: readonly BuiltinSubagentRole[]): SubagentsView {
  const deleted = new Set(state.deletedBuiltins);
  const roles: SubagentRoleView[] = [];
  for (const builtin of builtins) {
    if (deleted.has(builtin.name)) continue;
    const override = state.overrides[builtin.name] ?? {};
    const tier = override.tier ?? builtin.tier;
    const prompt = override.prompt ?? builtin.prompt;
    roles.push({
      name: builtin.name, description: builtin.description, tier, prompt, builtin: true,
      modified: tier !== builtin.tier || prompt !== builtin.prompt,
      usedBySkills: skillsUsingRole(builtin.name),
    });
  }
  for (const custom of state.custom) {
    roles.push({ ...custom, builtin: false, modified: false, usedBySkills: skillsUsingRole(custom.name) });
  }
  return {
    enabled: state.enabled,
    roles,
    deletedBuiltins: builtins.filter((builtin) => deleted.has(builtin.name))
      .map((builtin) => ({ name: builtin.name, description: builtin.description, usedBySkills: skillsUsingRole(builtin.name) })),
  };
}

export interface SaveSubagentRoleInput {
  name: string;
  /** The role's name before this save, when a custom role is renamed. */
  originalName?: string;
  description?: string;
  tier: TaskTier;
  prompt: string;
}

/**
 * Saves a role. A built-in name edits that built-in (tier and prompt only; a deleted one is edited back into the list). Any
 * other name creates or replaces a custom role; `originalName` renames one.
 */
export function saveSubagentRole(state: SubagentRolesState, builtins: readonly BuiltinSubagentRole[], input: SaveSubagentRoleInput): SubagentRolesState {
  const name = input.name.trim();
  const prompt = input.prompt.replace(/\r\n/g, "\n").trim();
  if (!prompt) throw new SubagentRoleError("missing_prompt", "The role needs a prompt.");
  if (prompt.length > SUBAGENT_ROLE_PROMPT_MAX) throw new SubagentRoleError("too_long", `The prompt is longer than ${SUBAGENT_ROLE_PROMPT_MAX} characters.`);
  const original = input.originalName?.trim() || name;
  const builtin = builtins.find((role) => role.name === original);
  if (builtin) return saveBuiltinRole(state, builtin, name, input.tier, prompt);
  if (builtins.some((role) => role.name === name)) throw new SubagentRoleError("builtin_name", `"${name}" is a built-in role. Bring it back instead of creating it.`);
  return saveCustomRole(state, { name, description: input.description ?? "", tier: input.tier, prompt }, input.originalName ? original : undefined);
}

function saveBuiltinRole(state: SubagentRolesState, builtin: BuiltinSubagentRole, name: string, tier: TaskTier, prompt: string): SubagentRolesState {
  if (name !== builtin.name) throw new SubagentRoleError("builtin_name", "A built-in role keeps its name.");
  const override: BuiltinRoleOverride = {};
  if (tier !== builtin.tier) override.tier = tier;
  if (prompt !== builtin.prompt.trim()) override.prompt = prompt;
  const overrides = { ...state.overrides };
  if (Object.keys(override).length > 0) overrides[builtin.name] = override;
  else delete overrides[builtin.name];
  return { ...state, overrides, deletedBuiltins: state.deletedBuiltins.filter((deletedName) => deletedName !== builtin.name) };
}

function saveCustomRole(state: SubagentRolesState, input: CustomSubagentRole, renamedFrom: string | undefined): SubagentRolesState {
  if (!SUBAGENT_ROLE_NAME_PATTERN.test(input.name)) {
    throw new SubagentRoleError("invalid_name", "A role name uses lowercase letters, digits, and hyphens, starts with a letter or digit, and is at most 40 characters.");
  }
  const description = input.description.replace(/\s+/g, " ").trim();
  if (!description) throw new SubagentRoleError("missing_description", "The role needs a sentence on what it is for.");
  if (description.length > SUBAGENT_ROLE_DESCRIPTION_MAX) throw new SubagentRoleError("too_long", `The description is longer than ${SUBAGENT_ROLE_DESCRIPTION_MAX} characters.`);
  const index = state.custom.findIndex((role) => role.name === (renamedFrom ?? input.name));
  if (renamedFrom && index < 0) throw new SubagentRoleError("not_found", `There is no role named "${renamedFrom}".`);
  if (state.custom.some((role, at) => role.name === input.name && at !== index)) throw new SubagentRoleError("name_taken", `A role named "${input.name}" already exists.`);
  const custom = [...state.custom];
  const role = { ...input, description };
  if (index >= 0) custom[index] = role;
  else custom.push(role);
  return { ...state, custom };
}

/** Deletes a role. A built-in goes to the deleted list, where it can be brought back; a custom role is gone. */
export function deleteSubagentRole(state: SubagentRolesState, builtins: readonly BuiltinSubagentRole[], name: string): SubagentRolesState {
  if (builtins.some((role) => role.name === name)) {
    if (state.deletedBuiltins.includes(name)) throw new SubagentRoleError("not_found", `There is no role named "${name}".`);
    const overrides = { ...state.overrides };
    delete overrides[name];
    return { ...state, overrides, deletedBuiltins: [...state.deletedBuiltins, name] };
  }
  if (!state.custom.some((role) => role.name === name)) throw new SubagentRoleError("not_found", `There is no role named "${name}".`);
  return { ...state, custom: state.custom.filter((role) => role.name !== name) };
}

/** Puts a built-in role back as Picky ships it: undeletes it and drops the user's edits. */
export function restoreSubagentRole(state: SubagentRolesState, builtins: readonly BuiltinSubagentRole[], name: string): SubagentRolesState {
  if (!builtins.some((role) => role.name === name)) throw new SubagentRoleError("not_builtin", `"${name}" is not a built-in role.`);
  const overrides = { ...state.overrides };
  delete overrides[name];
  return { ...state, overrides, deletedBuiltins: state.deletedBuiltins.filter((deletedName) => deletedName !== name) };
}

/** Drops what no longer applies: edits and deletions of roles Picky stopped shipping, and custom roles a new built-in shadows. */
export function normalizeSubagentRolesState(state: SubagentRolesState, builtins: readonly BuiltinSubagentRole[]): SubagentRolesState {
  const names = new Set(builtins.map((role) => role.name));
  return {
    enabled: state.enabled,
    overrides: Object.fromEntries(Object.entries(state.overrides).filter(([name]) => names.has(name))),
    deletedBuiltins: [...new Set(state.deletedBuiltins)].filter((name) => names.has(name)),
    custom: state.custom.filter((role, index, all) => !names.has(role.name) && all.findIndex((other) => other.name === role.name) === index),
  };
}

// MARK: - Shipped definitions and the files the subagent provider reads

/** Reads the `key: value` front matter the shipped role files use. Returns nothing for a file without it. */
export function parseRoleFile(content: string): { fields: Record<string, string>; body: string } | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!match) return undefined;
  const fields: Record<string, string> = {};
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    fields[line.slice(0, separator).trim()] = line.slice(separator + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return { fields, body: (match[2] ?? "").trim() };
}

/** A shipped role file as a Picky role, or nothing when Picky does not ship a role of that name. */
export function builtinRoleFromFile(content: string): BuiltinSubagentRole | undefined {
  const parsed = parseRoleFile(content);
  const name = parsed?.fields.name;
  const description = parsed?.fields.description;
  if (!parsed || !name || !description || !parsed.body) return undefined;
  const tier = BUILTIN_ROLE_TIERS[name];
  if (!tier) return undefined;
  const tools = parsed.fields.tools?.split(",").map((tool) => tool.trim()).filter(Boolean);
  return { name, description, tier, prompt: parsed.body, ...(tools && tools.length > 0 ? { tools } : {}) };
}

/** Built-in roles in the Hub's order, from the shipped files' contents. */
export function builtinRolesFromFiles(contents: readonly string[]): BuiltinSubagentRole[] {
  const byName = new Map(contents.flatMap((content) => { const role = builtinRoleFromFile(content); return role ? [[role.name, role] as const] : []; }));
  return BUILTIN_ROLE_NAMES.flatMap((name) => { const role = byName.get(name); return role ? [role] : []; });
}

const yamlString = (value: string): string => JSON.stringify(value);

/**
 * The files of the roles in use, by file name, in the format the subagent provider reads. A tier without a known model
 * (the main agent has not started since Picky was installed) leaves the model out, so the run uses Pi's default.
 */
export function subagentRoleFiles(
  state: SubagentRolesState,
  builtins: readonly BuiltinSubagentRole[],
  tierModels: Partial<Record<TaskTier, ModelSelection>>,
): Record<string, string> {
  const tools = new Map(builtins.map((role) => [role.name, role.tools] as const));
  const files: Record<string, string> = {};
  for (const role of subagentsView(state, builtins).roles) {
    const selection = tierModels[role.tier];
    const roleTools = role.builtin ? tools.get(role.name) : undefined;
    const lines = [
      "---",
      `name: ${role.name}`,
      `description: ${yamlString(role.description)}`,
      ...(selection ? [`model: ${yamlString(`${selection.provider}/${selection.model}`)}`, `thinking: ${selection.thinking}`] : []),
      ...(roleTools ? [`tools: ${roleTools.join(",")}`] : []),
      "---",
      "",
      role.prompt,
      "",
    ];
    files[`${role.name}.md`] = lines.join("\n");
  }
  return files;
}
