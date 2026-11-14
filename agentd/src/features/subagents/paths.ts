import { join } from "node:path";

/** Read by Picky's patch of the vendored subagent provider (`vendor/async-task-providers/PROVENANCE.txt`). */
export const SUBAGENT_AGENTS_DIR_ENV = "PI_SUBAGENT_AGENTS_DIR";
export const SUBAGENT_DISABLED_FILE_ENV = "PI_SUBAGENT_DISABLED_FILE";

/** The role files of the roles in use. The primary writes them; every daemon's subagent provider reads them. */
export function subagentAgentsDir(appSupportDir: string): string {
  return join(appSupportDir, "Subagents", "agents");
}

/** Present while the user has subagents turned off. */
export function subagentDisabledFile(appSupportDir: string): string {
  return join(appSupportDir, "Subagents", "disabled");
}

/** What the user chose: on or off, edits of built-in roles, and their own roles. */
export function subagentRolesFile(appSupportDir: string): string {
  return join(appSupportDir, "Core", "subagents.json");
}

/**
 * Points this daemon's subagent provider at Picky's roles and switch. Every daemon calls it at startup, before any
 * session loads the provider. A value already set wins, as with the bundled Pi.
 */
export function usePickySubagentRoles(appSupportDir: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!env[SUBAGENT_AGENTS_DIR_ENV]?.trim()) env[SUBAGENT_AGENTS_DIR_ENV] = subagentAgentsDir(appSupportDir);
  if (!env[SUBAGENT_DISABLED_FILE_ENV]?.trim()) env[SUBAGENT_DISABLED_FILE_ENV] = subagentDisabledFile(appSupportDir);
}
