import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { builtinRolesFromFiles, type BuiltinSubagentRole } from "../../domain/subagent-roles.js";
import { logAgentd } from "../../local-log.js";

/** Both the TypeScript source and the compiled output live two directories below the agentd root. */
const agentdRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * The role files that ship inside the vendored subagent provider: the packaged capsule in the app, the vendored copy
 * in a checkout. Picky takes its built-in roles from them, so a role's shipped prompt exists once.
 */
export function shippedRoleSeedDir(root: string = agentdRoot): string | undefined {
  return [
    join(root, "async-task-providers", "packages", "subagent", "seeds", "agents"),
    join(root, "vendor", "async-task-providers", "packages", "subagent", "seeds", "agents"),
  ].find((dir) => existsSync(dir));
}

export function loadBuiltinSubagentRoles(dir: string | undefined = shippedRoleSeedDir()): BuiltinSubagentRole[] {
  if (!dir) {
    logAgentd("subagent role seeds missing", {});
    return [];
  }
  try {
    return builtinRolesFromFiles(readdirSync(dir).filter((name) => name.endsWith(".md")).sort().map((name) => readFileSync(join(dir, name), "utf8")));
  } catch (error) {
    logAgentd("subagent role seeds unreadable", { error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}
