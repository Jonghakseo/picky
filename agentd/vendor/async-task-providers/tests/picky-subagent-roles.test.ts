import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { loadBuiltinSubagentRoles } from "../../../src/features/subagents/builtin-roles.js";
import { subagentAgentsDir, subagentDisabledFile, subagentRolesFile, usePickySubagentRoles } from "../../../src/features/subagents/paths.js";
import { SubagentRolesService } from "../../../src/features/subagents/service.js";
import { SubagentRolesStore, type TierModels } from "../../../src/features/subagents/store.js";
import { discoverAgents } from "../packages/subagent/agents.js";

// Picky's roles reach a subagent run only through the files the primary writes and the vendored provider reads.
// These tests run both real ends: Picky's service on one side, the provider's own discovery on the other.

let root: string;
const saved = { ...process.env };
const claude: TierModels = {
  fast: { provider: "anthropic", model: "claude-haiku-5-5", thinking: "low" },
  balanced: { provider: "anthropic", model: "claude-sonnet-5-6", thinking: "medium" },
  powerful: { provider: "anthropic", model: "claude-opus-5-6", thinking: "high" },
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "picky-subagent-roles-"));
  process.env.PI_CODING_AGENT_DIR = join(root, "pi");
  delete process.env.PI_SUBAGENT_AGENTS_DIR;
  delete process.env.PI_SUBAGENT_DISABLED_FILE;
  usePickySubagentRoles(root);
});

afterEach(async () => {
  process.env = { ...saved };
  await rm(root, { recursive: true, force: true });
});

function service(tierModels: () => TierModels | undefined = () => claude): SubagentRolesService {
  return new SubagentRolesService({
    store: new SubagentRolesStore(subagentRolesFile(root)),
    builtins: loadBuiltinSubagentRoles(),
    agentsDir: subagentAgentsDir(root),
    disabledFile: subagentDisabledFile(root),
    tierModels,
  });
}

/** What a Pickle's subagent provider would run each role with. */
const provided = () => Object.fromEntries(discoverAgents(root).agents.map((agent) => [agent.name, agent]));

it("gives a Pickle the five shipped roles, each on its tier's model", async () => {
  await service().ready;

  const roles = provided();
  expect(Object.keys(roles).sort()).toEqual(["challenger", "reviewer", "searcher", "verifier", "worker"]);
  expect([roles.worker?.model, roles.worker?.thinking]).toEqual(["anthropic/claude-sonnet-5-6", "medium"]);
  expect([roles.reviewer?.model, roles.reviewer?.thinking]).toEqual(["anthropic/claude-opus-5-6", "high"]);
  expect([roles.searcher?.model, roles.searcher?.thinking]).toEqual(["anthropic/claude-haiku-5-5", "low"]);
  // The shipped tool limits stay: a reviewer has no edit tool, a worker does.
  expect(roles.reviewer?.tools).not.toContain("edit");
  expect(roles.worker?.tools).toContain("edit");
  expect(roles.worker?.systemPrompt).toContain("worker");
});

it("applies the user's edits, deletions, and own roles to the next run", async () => {
  const roles = service();
  await roles.saveRole({ name: "reviewer", tier: "fast", prompt: "Review only what changed." });
  await roles.deleteRole("challenger");
  const view = await roles.saveRole({ name: "doc-writer", description: "Writes release notes", tier: "balanced", prompt: "Write the notes." });

  expect(view.roles.find((role) => role.name === "reviewer")).toMatchObject({ modified: true, tier: "fast" });
  expect(view.deletedBuiltins.map((role) => role.name)).toEqual(["challenger"]);
  const now = provided();
  expect(Object.keys(now).sort()).toEqual(["doc-writer", "reviewer", "searcher", "verifier", "worker"]);
  expect(now.reviewer?.model).toBe("anthropic/claude-haiku-5-5");
  expect(now.reviewer?.systemPrompt).toContain("Review only what changed.");
  expect(now["doc-writer"]).toMatchObject({ description: "Writes release notes", model: "anthropic/claude-sonnet-5-6" });
  // A role the user wrote has every tool.
  expect(now["doc-writer"]?.toolsConfigured).toBe(false);

  await roles.restoreRole("challenger");
  await roles.restoreRole("reviewer");
  expect(provided().reviewer?.model).toBe("anthropic/claude-opus-5-6");
  expect(Object.keys(provided())).toContain("challenger");
});

it("refuses a bad role without changing what a Pickle gets", async () => {
  const roles = service();
  await roles.ready;
  await expect(roles.saveRole({ name: "Bad Name", description: "d", tier: "fast", prompt: "p" })).rejects.toMatchObject({ code: "invalid_name" });
  expect(Object.keys(provided()).sort()).toEqual(["challenger", "reviewer", "searcher", "verifier", "worker"]);
});

// parity: P23-201
it("marks subagents off for the provider, and on again", async () => {
  const roles = service();
  expect((await roles.view()).enabled).toBe(true);
  expect(existsSync(process.env.PI_SUBAGENT_DISABLED_FILE!)).toBe(false);

  expect((await roles.setEnabled(false)).enabled).toBe(false);
  expect(existsSync(process.env.PI_SUBAGENT_DISABLED_FILE!)).toBe(true);
  // The switch survives a restart.
  expect((await service().view()).enabled).toBe(false);

  await roles.setEnabled(true);
  expect(existsSync(process.env.PI_SUBAGENT_DISABLED_FILE!)).toBe(false);
});

it("follows a change of the tier models, and keeps the last known ones across a restart", async () => {
  let models: TierModels | undefined;
  const roles = service(() => models);
  await roles.ready;
  // Before the main agent has started no tier has a model, so the run uses Pi's default.
  expect(provided().worker?.model).toBeUndefined();

  models = claude;
  await roles.refreshTierModels();
  expect(provided().worker?.model).toBe("anthropic/claude-sonnet-5-6");

  models = { ...claude, balanced: { provider: "openai-codex", model: "gpt-6.1-sol", thinking: "high" } };
  await roles.refreshTierModels();
  expect([provided().worker?.model, provided().worker?.thinking]).toEqual(["openai-codex/gpt-6.1-sol", "high"]);

  // After a restart the main model is unknown again; the files keep the models of the last time it was known.
  const restarted = service(() => undefined);
  await restarted.ready;
  await restarted.saveRole({ name: "worker", tier: "balanced", prompt: "Mine." });
  expect(provided().worker?.model).toBe("openai-codex/gpt-6.1-sol");
});
