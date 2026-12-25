import { describe, expect, it } from "vitest";
import {
  DEFAULT_SUBAGENT_ROLES_STATE, SubagentRoleError, builtinRolesFromFiles, deleteSubagentRole, normalizeSubagentRolesState,
  restoreSubagentRole, saveSubagentRole, subagentRoleFiles, subagentsView, type BuiltinSubagentRole, type SubagentRolesState,
} from "./subagent-roles.js";

const builtins: BuiltinSubagentRole[] = [
  { name: "worker", description: "Implements", tier: "balanced", prompt: "Shipped worker prompt.", tools: ["read", "edit"] },
  { name: "reviewer", description: "Reviews", tier: "powerful", prompt: "Shipped reviewer prompt.", tools: ["read", "bash"] },
];
const fresh = (): SubagentRolesState => structuredClone(DEFAULT_SUBAGENT_ROLES_STATE);
const codeOf = (work: () => unknown): string | undefined => {
  try { work(); } catch (error) { return error instanceof SubagentRoleError ? error.code : String(error); }
  return undefined;
};

describe("built-in roles", () => {
  it("are listed as shipped until the user changes one", () => {
    const view = subagentsView(fresh(), builtins);
    expect(view.enabled).toBe(true);
    expect(view.roles.map((role) => [role.name, role.tier, role.builtin, role.modified])).toEqual([
      ["worker", "balanced", true, false],
      ["reviewer", "powerful", true, false],
    ]);
    expect(view.deletedBuiltins).toEqual([]);
  });

  // parity: P23-202
  it("show an edit as modified, and saving the shipped values again clears it", () => {
    const edited = saveSubagentRole(fresh(), builtins, { name: "reviewer", tier: "balanced", prompt: "My reviewer prompt." });
    expect(subagentsView(edited, builtins).roles[1]).toMatchObject({ tier: "balanced", prompt: "My reviewer prompt.", modified: true });

    const back = saveSubagentRole(edited, builtins, { name: "reviewer", tier: "powerful", prompt: "Shipped reviewer prompt." });
    expect(back.overrides).toEqual({});
    expect(subagentsView(back, builtins).roles[1]?.modified).toBe(false);
  });

  it("keep following the shipped prompt when only the tier was changed", () => {
    const edited = saveSubagentRole(fresh(), builtins, { name: "worker", tier: "fast", prompt: "Shipped worker prompt." });
    const improved = builtins.map((role) => (role.name === "worker" ? { ...role, prompt: "Improved worker prompt." } : role));
    expect(subagentsView(edited, improved).roles[0]).toMatchObject({ tier: "fast", prompt: "Improved worker prompt." });
  });

  // parity: P23-202
  it("can be deleted and brought back as shipped", () => {
    const edited = saveSubagentRole(fresh(), builtins, { name: "reviewer", tier: "fast", prompt: "Mine." });
    const deleted = deleteSubagentRole(edited, builtins, "reviewer");
    const view = subagentsView(deleted, builtins);
    expect(view.roles.map((role) => role.name)).toEqual(["worker"]);
    expect(view.deletedBuiltins).toEqual([{ name: "reviewer", description: "Reviews", usedBySkills: ["self-healing", "stress-interview", "dynamic-workflow"] }]);

    const restored = subagentsView(restoreSubagentRole(deleted, builtins, "reviewer"), builtins);
    expect(restored.deletedBuiltins).toEqual([]);
    expect(restored.roles[1]).toMatchObject({ name: "reviewer", tier: "powerful", prompt: "Shipped reviewer prompt.", modified: false });
  });

  it("cannot be renamed, deleted twice, or restored when they are not built in", () => {
    expect(codeOf(() => saveSubagentRole(fresh(), builtins, { name: "critic", originalName: "reviewer", tier: "fast", prompt: "x" }))).toBe("builtin_name");
    const deleted = deleteSubagentRole(fresh(), builtins, "reviewer");
    expect(codeOf(() => deleteSubagentRole(deleted, builtins, "reviewer"))).toBe("not_found");
    expect(codeOf(() => restoreSubagentRole(fresh(), builtins, "doc-writer"))).toBe("not_builtin");
  });
});

describe("roles the user wrote", () => {
  const withCustom = (): SubagentRolesState => saveSubagentRole(fresh(), builtins, { name: "doc-writer", description: "  Writes\n docs ", tier: "fast", prompt: "Write docs.\r\n" });

  it("are listed after the built-in ones", () => {
    expect(subagentsView(withCustom(), builtins).roles.at(-1)).toEqual({
      name: "doc-writer", description: "Writes docs", tier: "fast", prompt: "Write docs.", builtin: false, modified: false, usedBySkills: [],
    });
  });

  // parity: P23-202
  it("can be renamed and deleted", () => {
    const renamed = saveSubagentRole(withCustom(), builtins, { name: "writer", originalName: "doc-writer", description: "Writes", tier: "balanced", prompt: "Write." });
    expect(renamed.custom.map((role) => role.name)).toEqual(["writer"]);
    expect(deleteSubagentRole(renamed, builtins, "writer").custom).toEqual([]);
  });

  it("are refused with a reason the client can word", () => {
    const base = { description: "Does things", tier: "fast" as const, prompt: "Do." };
    expect(codeOf(() => saveSubagentRole(fresh(), builtins, { ...base, name: "Doc Writer" }))).toBe("invalid_name");
    expect(codeOf(() => saveSubagentRole(fresh(), builtins, { ...base, name: "reviewer2", prompt: "  " }))).toBe("missing_prompt");
    expect(codeOf(() => saveSubagentRole(fresh(), builtins, { ...base, name: "helper", description: " " }))).toBe("missing_description");
    const other = saveSubagentRole(withCustom(), builtins, { ...base, name: "helper" });
    expect(codeOf(() => saveSubagentRole(other, builtins, { ...base, name: "doc-writer", originalName: "helper" }))).toBe("name_taken");
    expect(codeOf(() => saveSubagentRole(fresh(), builtins, { ...base, name: "renamed", originalName: "nope" }))).toBe("not_found");
    expect(codeOf(() => saveSubagentRole(withCustom(), builtins, { ...base, name: "reviewer", originalName: "doc-writer" }))).toBe("builtin_name");
    expect(codeOf(() => deleteSubagentRole(fresh(), builtins, "nope"))).toBe("not_found");
  });
});

it("drops edits of roles Picky stopped shipping and custom roles a new built-in shadows", () => {
  const stale: SubagentRolesState = {
    enabled: false,
    overrides: { reviewer: { tier: "fast" }, retired: { prompt: "x" } },
    deletedBuiltins: ["worker", "worker", "retired"],
    custom: [{ name: "reviewer", description: "d", tier: "fast", prompt: "p" }, { name: "mine", description: "d", tier: "fast", prompt: "p" }],
  };
  expect(normalizeSubagentRolesState(stale, builtins)).toEqual({
    enabled: false, overrides: { reviewer: { tier: "fast" } }, deletedBuiltins: ["worker"],
    custom: [{ name: "mine", description: "d", tier: "fast", prompt: "p" }],
  });
});

it("takes built-in roles from the shipped files, in Picky's order, skipping roles Picky does not ship", () => {
  const file = (name: string) => `---\nname: ${name}\ndescription: ${name} role\nthinking: high\ntools: read,grep\n---\n\nPrompt of ${name}.\n`;
  const roles = builtinRolesFromFiles([file("searcher"), file("browser"), file("worker"), "no front matter"]);
  expect(roles).toEqual([
    { name: "worker", description: "worker role", tier: "balanced", prompt: "Prompt of worker.", tools: ["read", "grep"] },
    { name: "searcher", description: "searcher role", tier: "fast", prompt: "Prompt of searcher.", tools: ["read", "grep"] },
  ]);
});

it("writes a role file that names its tier's model, and none while the tier's model is unknown", () => {
  const state = saveSubagentRole(fresh(), builtins, { name: "doc-writer", description: 'Says "hi": always', tier: "fast", prompt: "Write docs." });
  const files = subagentRoleFiles(state, builtins, { balanced: { provider: "anthropic", model: "claude-sonnet-5-5", thinking: "medium" } });
  expect(Object.keys(files)).toEqual(["worker.md", "reviewer.md", "doc-writer.md"]);
  expect(files["worker.md"]).toBe('---\nname: worker\ndescription: "Implements"\nmodel: "anthropic/claude-sonnet-5-5"\nthinking: medium\ntools: read,edit\n---\n\nShipped worker prompt.\n');
  expect(files["doc-writer.md"]).toBe('---\nname: doc-writer\ndescription: "Says \\"hi\\": always"\n---\n\nWrite docs.\n');
});
